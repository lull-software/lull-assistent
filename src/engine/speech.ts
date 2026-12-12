import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import sherpa from 'sherpa-onnx-node';
import type { SpeechConfig } from '../core/config.ts';
import { SAMPLE_RATE, encodeWav } from './audio.ts';
import { isInstalled, MODELS, modelFile, type ModelId } from './models.ts';
import { paths } from './paths.ts';
import { onPath, spawnTracked } from './proc.ts';

export interface SpeechEngine {
	/** For the status line, e.g. "moonshine-tiny-en" or "whisper.cpp large-v3-turbo". */
	readonly label: string;
	transcribe(samples: Float32Array): Promise<string>;
	close(): void;
}

/** Things speech models write for noise or silence. A transcript that is only one of these is dropped. */
const HALLUCINATIONS = new Set([
	'you',
	'thank you',
	'thanks',
	'thank you for watching',
	'thanks for watching',
	'bye',
	'blank audio',
	'music',
	'silence',
	'applause',
	'laughter'
]);

export function cleanTranscript(text: string): string {
	const t = text
		.replace(/\[[^\]]*\]|\([^)]*\)|[♪♫]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const key = t
		.toLowerCase()
		.replace(/[^a-z ]/g, '')
		.trim();
	return HALLUCINATIONS.has(key) || !key ? '' : t;
}

export function speechModelId(cfg: SpeechConfig): ModelId {
	return cfg.engine === 'whisper.cpp' ? cfg.model : cfg.engine;
}

export function speechLabel(cfg: SpeechConfig): string {
	return cfg.engine === 'whisper.cpp'
		? `whisper.cpp ${cfg.model.replace('whisper-', '')}`
		: cfg.engine;
}

/**
 * Starts the engine on first use and closes it after a quiet spell. The request model only runs
 * when someone asks something, so it should not hold memory or a GPU the rest of the time.
 */
export function lazySpeechEngine(
	cfg: SpeechConfig,
	wakeWords: string[],
	idleMs = 10 * 60_000
): SpeechEngine {
	let engine: Promise<SpeechEngine> | null = null;
	let idle: NodeJS.Timeout | undefined;
	const close = () => {
		clearTimeout(idle);
		engine?.then(
			(e) => e.close(),
			() => {}
		);
		engine = null;
	};
	return {
		label: speechLabel(cfg),
		async transcribe(samples) {
			clearTimeout(idle);
			const current = (engine ??= createSpeechEngine(cfg, wakeWords));
			try {
				return await (await current).transcribe(samples);
			} catch (e) {
				if (engine === current) close();
				throw e;
			} finally {
				idle = setTimeout(close, idleMs).unref();
			}
		},
		close
	};
}

export class MissingModelError extends Error {
	readonly code = 'model_missing';
}

export async function createSpeechEngine(
	cfg: SpeechConfig,
	wakeWords: string[]
): Promise<SpeechEngine> {
	const id = speechModelId(cfg);
	if (!isInstalled(id)) {
		throw new MissingModelError(`The ${id} model is not installed. Run: lull-assistent setup`);
	}
	return cfg.engine === 'whisper.cpp' ? whisperCpp(cfg, wakeWords) : sherpaEngine(cfg);
}

async function sherpaEngine(
	cfg: Extract<SpeechConfig, { engine: 'moonshine-tiny-en' | 'moonshine-base-en' | 'parakeet-v3' }>
): Promise<SpeechEngine> {
	const m = (name: string) => modelFile(cfg.engine, name);
	const model =
		cfg.engine === 'parakeet-v3'
			? {
					transducer: {
						encoder: m('encoder.int8.onnx'),
						decoder: m('decoder.int8.onnx'),
						joiner: m('joiner.int8.onnx')
					},
					modelType: 'nemo_transducer'
				}
			: {
					moonshine: {
						encoder: m('encoder_model.ort'),
						mergedDecoder: m('decoder_model_merged.ort')
					}
				};
	const recognizer = await sherpa.OfflineRecognizer.createAsync({
		featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
		modelConfig: {
			...model,
			tokens: m('tokens.txt'),
			numThreads: cfg.threads,
			provider: 'cpu',
			debug: 0
		}
	});
	return {
		label: cfg.engine,
		async transcribe(samples) {
			const stream = recognizer.createStream();
			stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
			const result = await recognizer.decodeAsync(stream);
			return cleanTranscript(result.text);
		},
		close() {}
	};
}

function request(
	socketPath: string,
	method: string,
	urlPath: string,
	body?: Buffer,
	type?: string
) {
	return new Promise<{ status: number; text: string }>((resolve, reject) => {
		const req = http.request(
			{
				socketPath,
				method,
				path: urlPath,
				headers: body ? { 'content-type': type!, 'content-length': body.length } : {},
				timeout: 30_000
			},
			(res) => {
				let text = '';
				res.setEncoding('utf8');
				res.on('data', (d: string) => (text += d));
				res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
			}
		);
		req.on('timeout', () => req.destroy(new Error('whisper-server timed out')));
		req.on('error', reject);
		req.end(body);
	});
}

function multipart(fields: Record<string, string>, file: Buffer) {
	const boundary = `lull${Math.random().toString(16).slice(2)}`;
	const parts: Buffer[] = [];
	for (const [k, v] of Object.entries(fields)) {
		parts.push(
			Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
		);
	}
	parts.push(
		Buffer.from(
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`
		),
		file,
		Buffer.from(`\r\n--${boundary}--\r\n`)
	);
	return { body: Buffer.concat(parts), type: `multipart/form-data; boundary=${boundary}` };
}

/** whisper.cpp's server on a private Unix socket. It keeps the model loaded, on the GPU when it has one. */
async function whisperCpp(
	cfg: Extract<SpeechConfig, { engine: 'whisper.cpp' }>,
	wakeWords: string[]
): Promise<SpeechEngine> {
	const server = onPath(cfg.server);
	if (!server) {
		throw new MissingModelError(
			`whisper-server was not found (${cfg.server}). Install whisper.cpp or set request.server in the config.`
		);
	}
	const socketPath = path.join(path.dirname(paths.socket), `whisper-${process.pid}.sock`);
	fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
	fs.rmSync(socketPath, { force: true });
	const model = modelFile(cfg.model, MODELS[cfg.model].files[0].name);
	const proc = spawnTracked(
		server,
		['-m', model, '-t', String(cfg.threads), '-l', cfg.language, '-nt', '--host', socketPath],
		{ stdio: ['ignore', 'ignore', 'pipe'] }
	);
	for (let i = 0; ; i++) {
		if (proc.child.exitCode !== null) throw new Error('whisper-server exited while starting');
		try {
			if ((await request(socketPath, 'GET', '/')).status === 200) break;
		} catch {}
		if (i > 600) throw new Error('whisper-server did not start within 30 s');
		await new Promise((r) => setTimeout(r, 50));
	}
	// Spelling the names out steers Whisper toward "Lull" instead of "lol" or "low".
	const prompt = wakeWords.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(', ') + '.';
	return {
		label: speechLabel(cfg),
		async transcribe(samples) {
			const { body, type } = multipart(
				{ response_format: 'json', temperature: '0', language: cfg.language, prompt },
				encodeWav(samples)
			);
			const res = await request(socketPath, 'POST', '/inference', body, type);
			if (res.status !== 200)
				throw new Error(`whisper-server answered ${res.status}: ${res.text.slice(0, 200)}`);
			return cleanTranscript((JSON.parse(res.text) as { text?: string }).text ?? '');
		},
		close() {
			proc.kill();
			fs.rmSync(socketPath, { force: true });
		}
	};
}
