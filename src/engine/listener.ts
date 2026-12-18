import sherpa from 'sherpa-onnx-node';
import { FRAME, SAMPLE_RATE } from './audio.ts';

// The always-on part. A loudness gate in front of Silero VAD: frames well under the room's
// noise floor never reach the model, so a quiet room costs almost nothing.

/** Frames kept while the gate is shut, so the start of a word is not cut off (256 ms). */
const PRE_ROLL = 8;
/** Frames the gate stays open after the last loud one, so the VAD hears the speech end (800 ms). */
const HANGOVER = 25;
/** How far above the noise floor a frame must be to open the gate. */
const OPEN_DB = 9;
/** Below this a frame is silence, whatever the floor says. */
const ABSOLUTE_MIN_DB = -62;

export interface ListenerStats {
	frames: number;
	/** Frames the loudness gate let through to the VAD. */
	vadFrames: number;
	segments: number;
	noiseFloorDb: number;
}

export interface Listener {
	push(frame: Float32Array): void;
	/** Ends any speech in progress, as at the end of a file. */
	flush(): void;
	reset(): void;
	/** Asks this many dB more of a frame to open the gate. */
	raise(db: number): void;
	readonly speaking: boolean;
	stats(): ListenerStats;
}

export function createListener(opts: {
	vadModel: string;
	onSpeechStart: () => void;
	onSegment: (samples: Float32Array) => void;
}): Listener {
	const vad = new sherpa.Vad(
		{
			sileroVad: {
				model: opts.vadModel,
				threshold: 0.5,
				minSpeechDuration: 0.25,
				minSilenceDuration: 0.5,
				maxSpeechDuration: 15,
				windowSize: FRAME
			},
			sampleRate: SAMPLE_RATE,
			numThreads: 1,
			provider: 'cpu',
			debug: 0
		},
		30
	);
	const preRoll: Float32Array[] = [];
	let floorDb = -50;
	let extraDb = 0;
	let openFor = 0;
	let speaking = false;
	const stats: ListenerStats = { frames: 0, vadFrames: 0, segments: 0, noiseFloorDb: floorDb };

	const drain = () => {
		while (!vad.isEmpty()) {
			const segment = vad.front(false);
			vad.pop();
			stats.segments++;
			opts.onSegment(new Float32Array(segment.samples));
		}
	};

	const feed = (frame: Float32Array) => {
		stats.vadFrames++;
		vad.acceptWaveform(frame);
		const now = vad.isDetected();
		if (now && !speaking) opts.onSpeechStart();
		speaking = now;
		drain();
	};

	return {
		get speaking() {
			return speaking;
		},
		push(frame) {
			stats.frames++;
			let sum = 0;
			for (let i = 0; i < frame.length; i++) sum += frame[i]! * frame[i]!;
			const db = 10 * Math.log10(sum / frame.length + 1e-12);
			const loud = db > Math.max(floorDb + OPEN_DB + extraDb, ABSOLUTE_MIN_DB);
			if (!speaking && !loud) {
				// Follow the floor down at once and up slowly, only while nobody talks.
				floorDb = db < floorDb ? db : floorDb + 0.02 * (db - floorDb);
				stats.noiseFloorDb = floorDb;
			}
			if (loud) openFor = HANGOVER;
			if (openFor > 0 || speaking) {
				if (openFor > 0) openFor--;
				while (preRoll.length) feed(preRoll.shift()!);
				feed(frame);
			} else {
				preRoll.push(frame);
				if (preRoll.length > PRE_ROLL) preRoll.shift();
			}
		},
		flush() {
			vad.flush();
			speaking = false;
			drain();
		},
		raise(db) {
			extraDb = db;
		},
		reset() {
			vad.reset();
			preRoll.length = 0;
			openFor = 0;
			speaking = false;
		},
		stats: () => ({ ...stats })
	};
}
