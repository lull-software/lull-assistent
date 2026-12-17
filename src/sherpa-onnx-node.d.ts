// The parts of sherpa-onnx-node that Sail uses. The package ships no type declarations.
declare module 'sherpa-onnx-node' {
	export interface Wave {
		samples: Float32Array;
		sampleRate: number;
	}
	export interface OfflineStream {
		acceptWaveform(wave: Wave): void;
	}
	export class OfflineRecognizer {
		static createAsync(config: object): Promise<OfflineRecognizer>;
		createStream(): OfflineStream;
		decodeAsync(stream: OfflineStream): Promise<{ text: string }>;
	}
	export interface SpeechSegment {
		samples: Float32Array;
		start: number;
	}
	export class Vad {
		constructor(config: object, bufferSizeInSeconds: number);
		acceptWaveform(samples: Float32Array): void;
		isEmpty(): boolean;
		isDetected(): boolean;
		front(enableExternalBuffer?: boolean): SpeechSegment;
		pop(): void;
		flush(): void;
		reset(): void;
	}
	export interface TtsRequest {
		text: string;
		sid: number;
		speed: number;
		generationConfig?: {
			sid?: number;
			speed?: number;
			numSteps?: number;
			extra?: Record<string, string | number>;
		};
	}
	export class OfflineTts {
		static createAsync(config: object): Promise<OfflineTts>;
		readonly sampleRate: number;
		readonly numSpeakers: number;
		generateAsync(request: TtsRequest): Promise<Wave>;
	}
	export function readWave(file: string): Wave;
	export function writeWave(file: string, wave: Wave): void;
	const sherpa: {
		OfflineRecognizer: typeof OfflineRecognizer;
		OfflineTts: typeof OfflineTts;
		Vad: typeof Vad;
		readWave: typeof readWave;
		writeWave: typeof writeWave;
	};
	export default sherpa;
}
