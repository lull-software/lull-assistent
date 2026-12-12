// Benchmarks whisper.cpp's whisper-server over the clip manifest. Usage: node bench-whispercpp.mjs <S> <model-file> <threads> <cpu|gpu> [audioCtx]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { wordErrors } from './wer.mjs';
const [S, modelFile, threadsArg, dev, acArg] = process.argv.slice(2);
const W = path.join(S, 'src/whisper.cpp/build/bin');
const port = 18000 + Math.floor(Math.random() * 1000);
const multilingual = !modelFile.includes('.en');
const args = [
	'-m',
	path.join(S, 'models/ggml', modelFile),
	'-t',
	threadsArg,
	'--port',
	String(port),
	'-nt',
	'-l',
	'en'
];
if (dev === 'cpu') args.push('-ng');
if (acArg) args.push('-ac', acArg);
const t0 = performance.now();
const srv = spawn(path.join(W, 'whisper-server'), args, {
	stdio: ['ignore', 'ignore', 'pipe'],
	env: { ...process.env, LD_LIBRARY_PATH: W }
});
let log = '';
srv.stderr.on('data', (d) => (log += d));
const procStat = () => {
	const f = fs.readFileSync(`/proc/${srv.pid}/stat`, 'utf8').split(') ')[1].split(' ');
	return (Number(f[11]) + Number(f[12])) * 10;
};
const rssMB = (k) =>
	Math.round(
		Number(
			fs.readFileSync(`/proc/${srv.pid}/status`, 'utf8').match(new RegExp(`${k}:\\s+(\\d+)`))[1]
		) / 1024
	);
async function ready() {
	for (let i = 0; i < 600; i++) {
		try {
			const r = await fetch(`http://127.0.0.1:${port}/`);
			if (r.ok) return;
		} catch {}
		await new Promise((r) => setTimeout(r, 50));
	}
	throw new Error('server did not start\n' + log);
}
await ready();
const loadMs = performance.now() - t0;
async function transcribe(file, language) {
	const fd = new FormData();
	fd.append('file', new Blob([fs.readFileSync(file)]), 'a.wav');
	fd.append('response_format', 'json');
	fd.append('temperature', '0');
	fd.append('language', language);
	const r = await fetch(`http://127.0.0.1:${port}/inference`, { method: 'POST', body: fd });
	return (await r.json()).text ?? '';
}
const manifest = JSON.parse(fs.readFileSync(path.join(S, 'audio/manifest.json'), 'utf8'));
const clips = manifest.filter((m) => (multilingual ? true : m.lang === 'en'));
await transcribe(clips[0].file, 'en');
const rssLoaded = rssMB('VmRSS');
const rows = [];
const cpuStart = procStat();
const wallStart = performance.now();
for (const c of clips) {
	const w0 = performance.now();
	const text = await transcribe(c.file, c.lang);
	rows.push({
		id: c.id,
		voice: c.voice,
		lang: c.lang,
		ref: c.text,
		hyp: text.trim(),
		seconds: c.seconds,
		wallMs: performance.now() - w0,
		...wordErrors(c.text, text)
	});
}
const cpuTotalMs = procStat() - cpuStart;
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
const engine = `whispercpp-${modelFile.replace(/^ggml-|\.bin$/g, '')}-${dev}${acArg ? '-ac' + acArg : ''}`;
const out = {
	engine,
	numThreads: Number(threadsArg),
	clips: rows.length,
	loadMs: Math.round(loadMs),
	rssLoadedMB: rssLoaded,
	maxRssMB: rssMB('VmHWM'),
	wallMsMedian: Math.round(med(rows.map((r) => r.wallMs))),
	wallMsP90: Math.round(p90(rows.map((r) => r.wallMs))),
	cpuMsMean: Math.round(cpuTotalMs / rows.length),
	rtf: +(sum((r) => r.wallMs) / 1000 / sum((r) => r.seconds)).toFixed(4),
	werEn: +(sum((r) => r.errors, en) / sum((r) => r.words, en)).toFixed(4),
	werNl: nl.length ? +(sum((r) => r.errors, nl) / sum((r) => r.words, nl)).toFixed(4) : null,
	emptyOutputs: rows.filter((r) => !r.hyp).length,
	gpu: /vulkan|Vulkan/.test(log)
		? (log.match(/ggml_vulkan: \d+ = [^\n]+/) || ['vulkan'])[0]
		: 'none'
};
srv.kill('SIGTERM');
fs.mkdirSync(path.join(S, 'bench/results'), { recursive: true });
fs.writeFileSync(
	path.join(S, `bench/results/stt-${engine}-t${threadsArg}.json`),
	JSON.stringify({ summary: out, rows }, null, 1)
);
console.log(JSON.stringify(out));
