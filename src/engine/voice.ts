import { spawn } from 'node:child_process';
import fs from 'node:fs';
import sherpa, { type OfflineTts } from 'sherpa-onnx-node';
import { VOICE_MODEL, VOICES, type Config } from '../core/config.ts';
import { languageOf, sentences, speakable } from '../core/spoken.ts';
import { concat, encodeWav } from './audio.ts';
import { isInstalled, modelFile } from './models.ts';
import { onPath } from './proc.ts';

// Reads answers aloud with Supertonic 3 inside the daemon. Each sentence is made while the one
// before it plays, so the first words come within a second however long the answer is.

/** The speakers through a player, or a WAV file for tests and demos. */
export type VoiceOutput = { kind: 'speakers' } | { kind: 'file'; file: string };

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

export interface Voice {
	readonly label: string;
	/** Loads the model now, so the first answer does not wait for it. */
	warm(): void;
	/** Says the text. Resolves once the last sound has played, or soon after the signal aborts. */
	say(text: string, signal: AbortSignal): Promise<void>;
	close(): void;
}

/** How to play raw mono floats at a rate, or null when no player is installed. */
export function findPlayer(): ((rate: number) => [string, string[]]) | null {
	if (onPath('pw-play')) {
		return (rate) => [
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
				'-'
			]
		];
	}
	if (onPath('paplay')) {
		return (rate) => [
			'paplay',
			['--raw', `--rate=${rate}`, '--channels=1', '--format=float32le', '--client-name=Lull']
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

	async function sayNow(text: string, signal: AbortSignal) {
		if (!isInstalled(VOICE_MODEL)) throw new Error(`The ${VOICE_MODEL} voice is not installed.`);
		const engine = await load();
		const sid = VOICES.indexOf(settings().voice);
		const fallback = languageOf(text);
		const pause = new Float32Array(Math.round(PAUSE_S * engine.sampleRate));
		let player: ReturnType<typeof spawn> | null = null;
		let exited: Promise<void> = Promise.resolve();
		const stop = () => player?.kill('SIGTERM');
		signal.addEventListener('abort', stop);
		try {
			let first = true;
			for (const sentence of sentences(text)) {
				if (signal.aborted) return;
				const lang = languageOf(sentence, fallback);
				const audio = await engine.generateAsync({
					text: speakable(sentence, lang),
					sid,
					speed: 1,
					generationConfig: { sid, speed: 1, numSteps: STEPS, extra: { lang } }
				});
				if (signal.aborted) return;
				const parts = first ? [trim(audio.samples)] : [pause, trim(audio.samples)];
				first = false;
				if (output.kind === 'file') {
					written.push(...parts);
					continue;
				}
				if (!player) {
					const command = findPlayer()?.(engine.sampleRate);
					if (!command) throw new Error('No audio player found: install pipewire (pw-play).');
					player = spawn(command[0], command[1], { stdio: ['pipe', 'ignore', 'ignore'] });
					const child = player;
					exited = new Promise((resolve, reject) => {
						child.on('error', reject);
						child.on('close', () => resolve());
					});
					// A stop returns before awaiting it, and an unhandled rejection ends the daemon.
					exited.catch(() => {});
					child.stdin!.on('error', () => {});
				}
				for (const p of parts)
					player.stdin!.write(Buffer.from(p.buffer, p.byteOffset, p.byteLength));
			}
			if (output.kind === 'file') {
				fs.writeFileSync(output.file, encodeWav(concat(written), engine.sampleRate));
				return;
			}
			player?.stdin!.end();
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
		say(text, signal) {
			const turn = last.then(() => sayNow(text, signal));
			last = turn.catch(() => {});
			return turn;
		},
		close
	};
}
