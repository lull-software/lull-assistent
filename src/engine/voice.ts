import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import sherpa, { type OfflineTts } from 'sherpa-onnx-node';
import { VOICE_MODEL, VOICES, type Config } from '../core/config.ts';
import { languageOf, sentences, speakable, type Lang } from '../core/spoken.ts';
import { concat, encodeWav } from './audio.ts';
import { isInstalled, modelFile } from './models.ts';
import { onPath } from './proc.ts';
import { playOn } from './speakers.ts';

// Each sentence is made while the one before it plays, so the first words come within a second
// however long the answer is. An answer that is still streaming in is said as its sentences come.

/** `speakers` gives the output devices picked in the config, read before each talk. */
export type VoiceOutput =
	{ kind: 'speakers'; speakers: () => string[] } | { kind: 'file'; file: string };

/** Supertonic's flow steps per sentence: 5 reads as clearly as its default 8 at 60% of the time. */
export const STEPS = 5;
/**
 * Silence between sentences. Longer than the voice detector's 0.5 s, so the echo of each
 * sentence ends a stretch of speech and a "stop" said over the answer is heard a sentence later.
 */
export const PAUSE_S = 0.6;
/** Supertonic pads each sentence with half a second of silence on both ends. */
const QUIET = 0.005;
/** How long the room may echo the last word before Lull listens for a follow-up. */
export const TAIL_MS = 300;

/** The text of one talk, handed over as it comes in. */
export interface Script {
	add(text: string, lang: Lang): void;
	/** Nothing more follows: the talk ends once all of it is said. */
	end(): void;
}

export interface Voice {
	readonly label: string;
	/** Loads the model now, so the first answer does not wait for it. */
	warm(): void;
	/**
	 * Starts a talk. `done` resolves once the last sound has played after the script ended, or
	 * soon after the signal aborts.
	 */
	talk(signal: AbortSignal): { script: Script; done: Promise<void> };
	close(): void;
}

/** How far ahead of the player Lull keeps silence while it waits for the next sentence. */
const AHEAD_S = 0.15;

function queue() {
	const items: { text: string; lang: Lang }[] = [];
	let ended = false;
	let wake: () => void = () => {};
	return {
		add(text: string, lang: Lang) {
			if (text.trim()) items.push({ text, lang });
			wake();
		},
		end() {
			ended = true;
			wake();
		},
		/** The next text, null once the script ended, or undefined while more may come. */
		take() {
			return items.shift() ?? (ended ? null : undefined);
		},
		/** Resolves on new text, the end or an abort, or after `ms`. */
		wait(ms: number, signal: AbortSignal) {
			return new Promise<void>((resolve) => {
				const done = () => {
					clearTimeout(timer);
					signal.removeEventListener('abort', done);
					wake = () => {};
					resolve();
				};
				const timer = setTimeout(done, ms);
				signal.addEventListener('abort', done);
				wake = done;
			});
		}
	};
}

/** A player command for one output device, or for the default output when it is null. */
export type Player = (rate: number, speaker: string | null) => [string, string[]];

export function findPlayer(): Player | null {
	if (onPath('pw-play')) {
		return (rate, speaker) => [
			'pw-play',
			[
				'--raw',
				'--rate',
				String(rate),
				'--channels',
				'1',
				'--format',
				'f32',
				'-P',
				'{ "application.name": "Lull assistent", "node.description": "Lull assistent" }',
				...(speaker ? ['--target', speaker] : []),
				'-'
			]
		];
	}
	if (onPath('paplay')) {
		return (rate, speaker) => [
			'paplay',
			[
				'--raw',
				`--rate=${rate}`,
				'--channels=1',
				'--format=float32le',
				'--client-name=Lull',
				...(speaker ? [`--device=${speaker}`] : [])
			]
		];
	}
	if (onPath('aplay')) {
		return (rate) => [
			'aplay',
			['-q', '-t', 'raw', '-f', 'FLOAT_LE', '-r', String(rate), '-c', '1']
		];
	}
	return null;
}

export function trim(samples: Float32Array): Float32Array {
	let start = 0;
	let end = samples.length;
	while (start < end && Math.abs(samples[start]!) < QUIET) start++;
	while (end > start && Math.abs(samples[end - 1]!) < QUIET) end--;
	return samples.subarray(start, end);
}

export function loadVoice(threads: number): Promise<OfflineTts> {
	const m = (name: string) => modelFile(VOICE_MODEL, name);
	return sherpa.OfflineTts.createAsync({
		model: {
			supertonic: {
				durationPredictor: m('duration_predictor.int8.onnx'),
				textEncoder: m('text_encoder.int8.onnx'),
				vectorEstimator: m('vector_estimator.int8.onnx'),
				vocoder: m('vocoder.int8.onnx'),
				ttsJson: m('tts.json'),
				unicodeIndexer: m('unicode_indexer.bin'),
				voiceStyle: m('voice.bin')
			},
			numThreads: threads,
			provider: 'cpu',
			debug: false
		}
	});
}

/** settings is read on every use: a new voice takes effect at once, new threads on the next load. */
export function createVoice(
	settings: () => Config['speak'],
	output: VoiceOutput,
	idleMs = 10 * 60_000
): Voice {
	let tts: Promise<OfflineTts> | null = null;
	let threads = 0;
	let idle: NodeJS.Timeout | undefined;
	const written: Float32Array[] = [];

	const load = () => {
		clearTimeout(idle);
		if (threads !== settings().threads) tts = null;
		threads = settings().threads;
		tts ??= loadVoice(threads);
		tts.catch(() => (tts = null));
		return tts;
	};

	const close = () => {
		clearTimeout(idle);
		// The model's memory goes with its last reference.
		tts = null;
	};

	/** One take at a time on the one model. A stopped take still ends the sentence it is making. */
	let last: Promise<void> = Promise.resolve();

	async function sayNow(script: ReturnType<typeof queue>, signal: AbortSignal) {
		if (!isInstalled(VOICE_MODEL)) throw new Error(`The ${VOICE_MODEL} voice is not installed.`);
		const engine = await load();
		const { voice, speed } = settings();
		const sid = VOICES.indexOf(voice);
		const rate = engine.sampleRate;
		const pause = new Float32Array(Math.round(PAUSE_S * rate));
		// PipeWire answers while the first sentence is made, so asking it adds no wait.
		const where = output.kind === 'speakers' ? playOn(output.speakers()) : null;
		let players: ChildProcess[] = [];
		let exited: Promise<unknown> = Promise.resolve();
		// Seconds of sound written to the players, and when they began to play them.
		let queued = 0;
		let since = 0;
		const play = (samples: Float32Array) => {
			if (!queued) since = performance.now();
			queued += samples.length / rate;
			const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
			for (const p of players) p.stdin!.write(bytes);
		};
		const stop = () => players.forEach((p) => p.kill('SIGTERM'));
		signal.addEventListener('abort', stop);
		try {
			let first = true;
			for (;;) {
				const next = script.take();
				if (next === null || signal.aborted) break;
				if (next === undefined) {
					// The player's stream must not run dry while the next sentence is made, so it gets silence.
					const ahead = queued - (performance.now() - since) / 1000;
					if (players.length && ahead < AHEAD_S) play(new Float32Array(Math.round(AHEAD_S * rate)));
					await script.wait(50, signal);
					continue;
				}
				for (const sentence of sentences(next.text)) {
					if (signal.aborted) return;
					const lang = languageOf(sentence, next.lang);
					const audio = await engine.generateAsync({
						text: speakable(sentence, lang),
						sid,
						speed,
						generationConfig: { sid, speed, numSteps: STEPS, extra: { lang } }
					});
					if (signal.aborted) return;
					const parts = first ? [trim(audio.samples)] : [pause, trim(audio.samples)];
					first = false;
					if (output.kind === 'file') {
						written.push(...parts);
						continue;
					}
					if (!players.length) {
						const command = findPlayer();
						if (!command) throw new Error('No audio player found: install pipewire (pw-play).');
						const speakers = await where!;
						if (signal.aborted) return;
						players = speakers.map((speaker) => {
							const [cmd, args] = command(rate, speaker);
							return spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
						});
						exited = Promise.all(
							players.map(
								(child) =>
									new Promise<void>((resolve, reject) => {
										child.on('error', reject);
										child.on('close', () => resolve());
										child.stdin!.on('error', () => {});
									})
							)
						);
						// A stop returns before awaiting it, and an unhandled rejection ends the daemon.
						exited.catch(() => {});
					}
					for (const p of parts) play(p);
				}
			}
			if (signal.aborted) return;
			if (output.kind === 'file') {
				fs.writeFileSync(output.file, encodeWav(concat(written), rate));
				return;
			}
			for (const p of players) p.stdin!.end();
			await exited;
		} finally {
			signal.removeEventListener('abort', stop);
			if (signal.aborted) stop();
			idle = setTimeout(close, idleMs).unref();
		}
	}

	return {
		get label() {
			return `${VOICE_MODEL} ${settings().voice}`;
		},
		warm() {
			if (isInstalled(VOICE_MODEL)) load().catch(() => {});
		},
		talk(signal) {
			const script = queue();
			const done = last.then(() => sayNow(script, signal));
			last = done.catch(() => {});
			return { script, done };
		},
		close
	};
}
