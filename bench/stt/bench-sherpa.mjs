// Benchmarks one sherpa-onnx offline recognizer over the clip manifest. Usage: node bench-sherpa.mjs <S> <engine> <threads>
import sherpa from 'sherpa-onnx-node';
import fs from 'node:fs';
import path from 'node:path';
import { wordErrors } from './wer.mjs';
const [S, engine, threadsArg] = process.argv.slice(2);
const numThreads = Number(threadsArg || 4);
const M = path.join(S, 'models/sherpa');
const configs = {
	'whisper-tiny.en': {
		whisper: {
			encoder: `${M}/sherpa-onnx-whisper-tiny.en/tiny.en-encoder.int8.onnx`,
			decoder: `${M}/sherpa-onnx-whisper-tiny.en/tiny.en-decoder.int8.onnx`,
			language: 'en',
			task: 'transcribe',
			tailPaddings: -1
		},
		tokens: `${M}/sherpa-onnx-whisper-tiny.en/tiny.en-tokens.txt`
	},
	'whisper-base.en': {
		whisper: {
			encoder: `${M}/sherpa-onnx-whisper-base.en/base.en-encoder.int8.onnx`,
			decoder: `${M}/sherpa-onnx-whisper-base.en/base.en-decoder.int8.onnx`,
			language: 'en',
			task: 'transcribe',
			tailPaddings: -1
		},
		tokens: `${M}/sherpa-onnx-whisper-base.en/base.en-tokens.txt`
	},
	'moonshine-tiny-en': {
		moonshine: {
			encoder: `${M}/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27/encoder_model.ort`,
			mergedDecoder: `${M}/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27/decoder_model_merged.ort`
		},
		tokens: `${M}/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27/tokens.txt`
	},
	'moonshine-base-en': {
		moonshine: {
			encoder: `${M}/sherpa-onnx-moonshine-base-en-quantized-2026-02-27/encoder_model.ort`,
			mergedDecoder: `${M}/sherpa-onnx-moonshine-base-en-quantized-2026-02-27/decoder_model_merged.ort`
		},
		tokens: `${M}/sherpa-onnx-moonshine-base-en-quantized-2026-02-27/tokens.txt`
	},
	'parakeet-tdt-0.6b-v3': {
		transducer: {
			encoder: `${M}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/encoder.int8.onnx`,
			decoder: `${M}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/decoder.int8.onnx`,
			joiner: `${M}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/joiner.int8.onnx`
		},
		modelType: 'nemo_transducer',
		tokens: `${M}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/tokens.txt`
	}
};
const manifest = JSON.parse(fs.readFileSync(path.join(S, 'audio/manifest.json'), 'utf8'));
const englishOnly = !engine.startsWith('parakeet');
const clips = manifest.filter((m) => (englishOnly ? m.lang === 'en' : true));
const rss0 = process.memoryUsage().rss;
const t0 = performance.now();
const rec = new sherpa.OfflineRecognizer({
	featConfig: { sampleRate: 16000, featureDim: 80 },
	modelConfig: { ...configs[engine], numThreads, provider: 'cpu', debug: 0 }
});
const loadMs = performance.now() - t0;
const rssLoaded = process.memoryUsage().rss;
const decode = (file) => {
	const w = sherpa.readWave(file);
	const s = rec.createStream();
	s.acceptWaveform({ samples: w.samples, sampleRate: w.sampleRate });
	rec.decode(s);
	return rec.getResult(s).text;
};
decode(clips[0].file); // warmup, not counted
const rows = [];
for (const c of clips) {
	const c0 = process.cpuUsage();
	const w0 = performance.now();
	const text = decode(c.file);
	const wallMs = performance.now() - w0;
	const cpu = process.cpuUsage(c0);
	rows.push({
		id: c.id,
		voice: c.voice,
		lang: c.lang,
		ref: c.text,
		hyp: text.trim(),
		seconds: c.seconds,
		wallMs,
		cpuMs: (cpu.user + cpu.system) / 1000,
		...wordErrors(c.text, text)
	});
}
const sum = (f, xs = rows) => xs.reduce((a, r) => a + f(r), 0);
const med = (xs) => {
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
};
const p90 = (xs) => {
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.floor(s.length * 0.9)];
};
const en = rows.filter((r) => r.lang === 'en'),
	nl = rows.filter((r) => r.lang === 'nl');
const out = {
	engine,
	numThreads,
	clips: rows.length,
	loadMs: Math.round(loadMs),
	rssLoadedMB: Math.round((rssLoaded - rss0) / 1048576),
	maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
	wallMsMedian: Math.round(med(rows.map((r) => r.wallMs))),
	wallMsP90: Math.round(p90(rows.map((r) => r.wallMs))),
	cpuMsMedian: Math.round(med(rows.map((r) => r.cpuMs))),
	rtf: +(sum((r) => r.wallMs) / 1000 / sum((r) => r.seconds)).toFixed(4),
	werEn: +(sum((r) => r.errors, en) / sum((r) => r.words, en)).toFixed(4),
	werNl: nl.length ? +(sum((r) => r.errors, nl) / sum((r) => r.words, nl)).toFixed(4) : null,
	emptyOutputs: rows.filter((r) => !r.hyp).length
};
fs.mkdirSync(path.join(S, 'bench/results'), { recursive: true });
fs.writeFileSync(
	path.join(S, `bench/results/stt-${engine}-t${numThreads}.json`),
	JSON.stringify({ summary: out, rows }, null, 1)
);
console.log(JSON.stringify(out));
