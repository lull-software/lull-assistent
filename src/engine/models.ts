import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { paths } from './paths.ts';

// Every model Lull can download, pinned by SHA-256 of each file it loads. A file whose hash
// does not match is deleted and never loaded.

const SHERPA = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const SHERPA_TTS = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models';
const GGML = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';

interface ModelFile {
	name: string;
	sha256: string;
}

export interface ModelEntry {
	id: string;
	/** What the model is for, shown by `lull-assistent setup`. */
	label: string;
	/** A single file, or a .tar.bz2 whose listed files are kept. */
	url: string;
	archive: boolean;
	files: ModelFile[];
}

export const MODELS = {
	'silero-vad': {
		id: 'silero-vad',
		label: 'Silero voice activity detector (0.6 MB)',
		url: `${SHERPA}/silero_vad.onnx`,
		archive: false,
		files: [
			{
				name: 'silero_vad.onnx',
				sha256: '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'
			}
		]
	},
	'moonshine-tiny-en': {
		id: 'moonshine-tiny-en',
		label: 'Moonshine tiny, English listening model (28 MB download)',
		url: `${SHERPA}/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27.tar.bz2`,
		archive: true,
		files: [
			{
				name: 'encoder_model.ort',
				sha256: '94e90a4654fc45cdfedb77c4c08e1739f48862998e58fada384b25118134f221'
			},
			{
				name: 'decoder_model_merged.ort',
				sha256: 'cf524c4862d36e9e5ab032eddc73637efd822d70e868ac575cf1a46e1e4708a0'
			},
			{
				name: 'tokens.txt',
				sha256: '2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049'
			}
		]
	},
	'moonshine-base-en': {
		id: 'moonshine-base-en',
		label: 'Moonshine base, English listening model (106 MB download)',
		url: `${SHERPA}/sherpa-onnx-moonshine-base-en-quantized-2026-02-27.tar.bz2`,
		archive: true,
		files: [
			{
				name: 'encoder_model.ort',
				sha256: '7c66495948d0d08ec1af454cd4b5514862ae6511e94712a60e6d83eaec8dc8cf'
			},
			{
				name: 'decoder_model_merged.ort',
				sha256: 'd9d7b333af34bc552580576ddcf248a1c6c839e0d3b43b09afb9376ed009899d'
			},
			{
				name: 'tokens.txt',
				sha256: '2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049'
			}
		]
	},
	'parakeet-v3': {
		id: 'parakeet-v3',
		label: 'Parakeet TDT 0.6B v3, 25 European languages, CPU (464 MB download)',
		url: `${SHERPA}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`,
		archive: true,
		files: [
			{
				name: 'encoder.int8.onnx',
				sha256: '1afbe69c1ffdabee94755f42e4daf1d93549131a3da11356bda84fcef0f2c479'
			},
			{
				name: 'decoder.int8.onnx',
				sha256: '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5'
			},
			{
				name: 'joiner.int8.onnx',
				sha256: 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98'
			},
			{
				name: 'tokens.txt',
				sha256: 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d'
			}
		]
	},
	'supertonic-3': {
		id: 'supertonic-3',
		label: 'Supertonic 3 voice for reading answers aloud, 31 languages, CPU (123 MB download)',
		url: `${SHERPA_TTS}/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2`,
		archive: true,
		files: [
			{
				name: 'duration_predictor.int8.onnx',
				sha256: 'c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db'
			},
			{
				name: 'text_encoder.int8.onnx',
				sha256: 'c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff'
			},
			{
				name: 'vector_estimator.int8.onnx',
				sha256: '20cd86fa5c6effedfda0e7cffe5b0569ca401c440a0c3a1d72bf39286c0db3fd'
			},
			{
				name: 'vocoder.int8.onnx',
				sha256: 'e923d60f53f95eb1ce235f1dc33ec56d9c057823c96fa6f8acf98f32b0da6152'
			},
			{
				name: 'tts.json',
				sha256: '42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09'
			},
			{
				name: 'unicode_indexer.bin',
				sha256: '8402ca48e5189a8950138580b0fff64db6f072f24ac07cd54ba8b2fbb9883b30'
			},
			{
				name: 'voice.bin',
				sha256: '67d5209b0ee8ce6c74105ffbe12fe6a7628aea3b4ba2fcb308a4a67938a93ce8'
			}
		]
	},
	'whisper-large-v3-turbo': {
		id: 'whisper-large-v3-turbo',
		label: 'Whisper large-v3-turbo for whisper.cpp, many languages (574 MB)',
		url: `${GGML}/ggml-large-v3-turbo-q5_0.bin`,
		archive: false,
		files: [
			{
				name: 'ggml-large-v3-turbo-q5_0.bin',
				sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2'
			}
		]
	},
	'whisper-small': {
		id: 'whisper-small',
		label: 'Whisper small for whisper.cpp, many languages (190 MB)',
		url: `${GGML}/ggml-small-q5_1.bin`,
		archive: false,
		files: [
			{
				name: 'ggml-small-q5_1.bin',
				sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb'
			}
		]
	},
	'whisper-base': {
		id: 'whisper-base',
		label: 'Whisper base for whisper.cpp, many languages (60 MB)',
		url: `${GGML}/ggml-base-q5_1.bin`,
		archive: false,
		files: [
			{
				name: 'ggml-base-q5_1.bin',
				sha256: '422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898'
			}
		]
	}
} as const satisfies Record<string, ModelEntry>;

export type ModelId = keyof typeof MODELS;

export function isModelId(id: string): id is ModelId {
	return Object.hasOwn(MODELS, id);
}

export function modelDir(id: ModelId): string {
	return path.join(paths.models, id);
}

export function modelFile(id: ModelId, name: string): string {
	return path.join(modelDir(id), name);
}

export function isInstalled(id: ModelId): boolean {
	return MODELS[id].files.every((f) => fs.existsSync(modelFile(id, f.name)));
}

async function sha256(file: string): Promise<string> {
	const hash = createHash('sha256');
	await pipeline(fs.createReadStream(file), hash);
	return hash.digest('hex');
}

function findFile(root: string, name: string): string | null {
	for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
		const p = path.join(root, entry.name);
		if (entry.isDirectory()) {
			const found = findFile(p, name);
			if (found) return found;
		} else if (entry.name === name) return p;
	}
	return null;
}

async function download(
	url: string,
	to: string,
	onProgress?: (done: number, total: number) => void,
	signal?: AbortSignal
) {
	const res = await fetch(url, { redirect: 'follow', signal });
	if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}): ${url}`);
	const total = Number(res.headers.get('content-length') ?? 0);
	let done = 0;
	const body = Readable.fromWeb(res.body as never);
	body.on('data', (chunk: Buffer) => {
		done += chunk.length;
		onProgress?.(done, total);
	});
	await pipeline(body, fs.createWriteStream(to), { signal });
}

/** Downloads a model, checks every file's SHA-256 and only then moves it into place. */
export async function installModel(
	id: ModelId,
	onProgress?: (done: number, total: number) => void,
	signal?: AbortSignal
): Promise<void> {
	const entry: ModelEntry = MODELS[id];
	if (isInstalled(id)) return;
	fs.mkdirSync(paths.models, { recursive: true });
	const staging = fs.mkdtempSync(path.join(paths.models, `.${id}-`));
	try {
		const fetched = path.join(staging, path.basename(entry.url));
		await download(entry.url, fetched, onProgress, signal);
		if (entry.archive) {
			await new Promise<void>((resolve, reject) => {
				const tar = spawn('tar', ['-xjf', fetched, '-C', staging], { stdio: 'ignore' });
				tar.on('error', reject);
				tar.on('exit', (code) =>
					code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))
				);
			});
		}
		const target = modelDir(id);
		fs.mkdirSync(target, { recursive: true });
		for (const f of entry.files) {
			const found = entry.archive ? findFile(staging, f.name) : fetched;
			if (!found) throw new Error(`${f.name} is missing from ${entry.url}`);
			const actual = await sha256(found);
			if (actual !== f.sha256) {
				throw new Error(`${f.name} has SHA-256 ${actual}, expected ${f.sha256}. Not installed.`);
			}
			fs.renameSync(found, path.join(target, f.name));
		}
	} finally {
		fs.rmSync(staging, { recursive: true, force: true });
	}
}
