import { spawn, type ChildProcess } from 'node:child_process';
import sherpa from 'sherpa-onnx-node';
import { ECHO_SOURCE, startCanceller, type Canceller } from './echo.ts';
import { onPath } from './proc.ts';

export const SAMPLE_RATE = 16_000;
/** 32 ms, the window Silero VAD works on. */
export const FRAME = 512;

export type FrameHandler = (frame: Float32Array) => Promise<void> | void;

export interface AudioSource {
	/**
	 * Calls onFrame with FRAME samples at a time until stopped. A file source waits for the
	 * promise onFrame returns, so a fast replay never runs ahead of transcription.
	 */
	start(onFrame: FrameHandler, onEnd: (error: Error | null) => void): void;
	stop(): void;
	/** True when time should come from the samples (a fast file replay), not the wall clock. */
	readonly audioClock: boolean;
	cancels?(): string | null;
}

export function concat(parts: Float32Array[]): Float32Array {
	const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

/** A 16-bit mono WAV file in memory. */
export function encodeWav(samples: Float32Array, rate = SAMPLE_RATE): Buffer {
	const data = Buffer.alloc(samples.length * 2);
	for (let i = 0; i < samples.length; i++) {
		data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), i * 2);
	}
	const header = Buffer.alloc(44);
	header.write('RIFF', 0);
	header.writeUInt32LE(36 + data.length, 4);
	header.write('WAVEfmt ', 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(rate, 24);
	header.writeUInt32LE(rate * 2, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write('data', 36);
	header.writeUInt32LE(data.length, 40);
	return Buffer.concat([header, data]);
}

/** Recorders tried in order, each asked for 16 kHz mono signed 16-bit raw PCM on stdout. */
function recorderCommand(source: string | null): [string, string[]] | null {
	if (onPath('pw-record')) {
		const args = [
			'--raw',
			'--rate',
			'16000',
			'--channels',
			'1',
			'--format',
			's16',
			'--latency',
			'64ms'
		];
		args.push('-P', '{ "application.name": "Lull Sail", "node.description": "Lull Sail" }');
		if (source) args.push('--target', source);
		return ['pw-record', [...args, '-']];
	}
	if (onPath('parec')) {
		const args = ['--raw', '--rate=16000', '--channels=1', '--format=s16le'];
		if (source) args.push(`--device=${source}`);
		return ['parec', args];
	}
	if (onPath('arecord')) {
		const args = ['-q', '-f', 'S16_LE', '-r', '16000', '-c', '1', '-t', 'raw'];
		if (source) args.push('-D', source);
		return ['arecord', args];
	}
	return null;
}

/** Splits a raw s16le byte stream into float frames, keeping the odd byte and partial frame. */
function framer(onFrame: (frame: Float32Array) => void) {
	let carry: Buffer = Buffer.alloc(0);
	let frame = new Float32Array(FRAME);
	let filled = 0;
	return (chunk: Buffer) => {
		const data: Buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk;
		const usable = data.length - (data.length % 2);
		for (let i = 0; i < usable; i += 2) {
			frame[filled++] = data.readInt16LE(i) / 32768;
			if (filled === FRAME) {
				onFrame(frame);
				frame = new Float32Array(FRAME);
				filled = 0;
			}
		}
		carry = Buffer.from(data.subarray(usable));
	};
}

export interface EchoRemoval {
	/** The output to remove the echo of, or null when the microphone hears none. */
	output: () => Promise<string | null>;
	file: string;
	/** Told when the canceller cannot start, and the microphone is recorded as it is. */
	failed: (reason: string) => void;
}

export function microphone(source: string | null, echo: EchoRemoval | null = null): AudioSource {
	let child: ChildProcess | null = null;
	let canceller: Canceller | null = null;
	let cancelled: string | null = null;
	let stopping = false;
	let run = 0;
	return {
		audioClock: false,
		cancels: () => cancelled,
		start(onFrame, onEnd) {
			stopping = false;
			const mine = ++run;
			let cancelling: Canceller | null = null;
			let why: string | null = null;
			const record = (target: string | null) => {
				const cmd = recorderCommand(target);
				if (!cmd) {
					onEnd(
						new Error(
							'No recorder found. Install PipeWire (pw-record), PulseAudio (parec) or ALSA (arecord).'
						)
					);
					return;
				}
				const push = framer((frame) => void onFrame(frame));
				let stderr = '';
				const recorder = spawn(cmd[0], cmd[1], { stdio: ['ignore', 'pipe', 'pipe'] });
				child = recorder;
				recorder.stdout!.on('data', (chunk: Buffer) => push(chunk));
				recorder.stderr!.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
				recorder.on('error', (e) => onEnd(e));
				recorder.on('exit', (code, signal) => {
					if (child === recorder) child = null;
					cancelling?.stop();
					if (stopping || mine !== run) return onEnd(null);
					onEnd(
						new Error(
							why ?? `${cmd[0]} stopped (${signal ?? code}): ${stderr.trim() || 'no output'}`
						)
					);
				});
			};
			if (!echo || !onPath('pw-record')) return record(source);
			(async () => {
				const output = await echo.output();
				if (stopping || mine !== run) return;
				if (!output) return record(source);
				const started = await startCanceller(source, output, echo.file);
				if (stopping || mine !== run) return started.stop();
				cancelling = canceller = started;
				cancelled = output;
				// Without it the recorder would hear nothing, or another microphone.
				void started.exited.then(() => {
					if (mine !== run) return;
					cancelled = null;
					why = 'The echo canceller stopped.';
					child?.kill('SIGTERM');
				});
				record(ECHO_SOURCE);
			})().catch((e: Error) => {
				if (stopping || mine !== run) return;
				echo.failed(e.message);
				record(source);
			});
		},
		stop() {
			stopping = true;
			run++;
			child?.kill('SIGTERM');
			canceller?.stop();
			canceller = null;
			cancelled = null;
		}
	};
}

/**
 * Plays a WAV file as if it came from the microphone: at real speed, or as fast as the daemon
 * can take it with time read from the samples. Used by the end-to-end test and for demos.
 */
export function wavFile(file: string, realtime: boolean): AudioSource {
	let stopped = false;
	return {
		audioClock: !realtime,
		start(onFrame, onEnd) {
			const wave = sherpa.readWave(file);
			if (wave.sampleRate !== SAMPLE_RATE) {
				onEnd(new Error(`${file} must be ${SAMPLE_RATE} Hz mono, it is ${wave.sampleRate} Hz`));
				return;
			}
			const samples = wave.samples;
			const startedAt = Date.now();
			(async () => {
				for (let at = 0; at + FRAME <= samples.length && !stopped; at += FRAME) {
					if (realtime) {
						const wait = startedAt + (at / SAMPLE_RATE) * 1000 - Date.now();
						if (wait > 0) await new Promise((r) => setTimeout(r, wait));
					}
					await onFrame(samples.slice(at, at + FRAME));
				}
				onEnd(null);
			})().catch((e) => onEnd(e instanceof Error ? e : new Error(String(e))));
		},
		stop() {
			stopped = true;
		}
	};
}
