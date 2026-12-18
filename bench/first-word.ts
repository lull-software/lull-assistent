// Measures how long after a spoken question Sail starts to say the answer, on the daemon as it
// runs live: microphone, voice detection, listening model, gate, state machine, the Claude
// adapter and the voice. Usage:
//   node bench/first-word.ts --session <session.wav> --recordings <dir> [--questions 5]
//     [--offset 0] [--cold] [--threads 2] [--json <file>]
// Each question starts a daemon whose microphone is a stand-in that plays the question from
// bench/session.py's recording in real time. Claude is a stand-in that replays an answer
// recorded with `bench/answer.ts --record`, with its timing: from a Claude Code that was already
// running, or with --cold from one started for the question. The player is a stand-in that notes
// when the first sound arrives and plays nothing. The models and the local gate model are real.
// Each question runs in a process of its own: a daemon started after another in the same process
// is slower, because the models of the ones before stay in memory.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
	options: {
		session: { type: 'string' },
		recordings: { type: 'string' },
		questions: { type: 'string', default: '3' },
		offset: { type: 'string', default: '0' },
		cold: { type: 'boolean', default: false },
		threads: { type: 'string', default: '2' },
		json: { type: 'string' }
	}
});
if (!values.session || !values.recordings) {
	throw new Error('Give --session <session.wav> and --recordings <dir>.');
}
const RATE = 16_000;
const LEAD_S = 1.5;
const questions = Number(values.questions);

if (questions > 1) {
	const results: (number | null)[] = [];
	const log: string[] = [];
	const out = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-first-word-'));
	for (let q = 0; q < questions; q++) {
		const json = path.join(out, `${q}.json`);
		const child = spawnSync(
			process.execPath,
			[
				import.meta.filename,
				...['--session', values.session, '--recordings', values.recordings],
				...['--questions', '1', '--offset', String(Number(values.offset) + q), '--json', json],
				...['--threads', values.threads!],
				...(values.cold ? ['--cold'] : [])
			],
			{ stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' }
		);
		process.stdout.write(child.stdout.replace(/^question 1:/m, `question ${q + 1}:`));
		const one = JSON.parse(fs.readFileSync(json, 'utf8'));
		results.push(...one.results);
		log.push(...one.log);
	}
	fs.rmSync(out, { recursive: true, force: true });
	const sorted = results.filter((r): r is number => r !== null).sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
	console.log(
		`first sound: median ${Math.round(median)} ms, ${sorted[0]} to ${sorted.at(-1)} ms, ` +
			`${sorted.length} of ${questions} questions`
	);
	if (values.json) fs.writeFileSync(values.json, JSON.stringify({ results, log }));
	process.exit(0);
}

// The question "Hey Sail, what is the capital of Australia", cut where its speech ends.
const parts = JSON.parse(fs.readFileSync(values.session.replace(/\.wav$/, '.json'), 'utf8')).parts;
const asked = parts.findIndex((p: { expect: string }) => p.expect === 'ask');
const wav = fs.readFileSync(values.session);
const all = new Int16Array(wav.buffer, wav.byteOffset + 44, (wav.length - 44) / 2);
const from = Math.round(parts[asked].at * RATE);
const clip = all.slice(from, Math.round(parts[asked + 1].at * RATE));
const loud = (i: number) => {
	let sum = 0;
	for (let j = i; j < i + 160; j++) sum += (clip[j] ?? 0) ** 2;
	return Math.sqrt(sum / 160) > 300;
};
let end = clip.length - 160;
while (end > 0 && !loud(end)) end -= 160;
const question = clip.subarray(0, end + 160);
const stream = new Int16Array(Math.round(LEAD_S * RATE) + question.length);
stream.set(question, Math.round(LEAD_S * RATE));
const speechEnd = (stream.length / RATE) * 1000;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-first-word-'));
const bin = path.join(dir, 'bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(dir, 'mic.raw'), Buffer.from(stream.buffer));
const side = values.cold ? 'cold' : 'ready';
const recordings = fs
	.readdirSync(values.recordings)
	.filter((f) => f.endsWith(`-${side}.json`))
	.sort((a, b) => parseInt(a) - parseInt(b))
	.map((f) => path.join(values.recordings!, f));
fs.writeFileSync(path.join(dir, 'next'), values.offset!);
const script = (name: string, body: string) =>
	fs.writeFileSync(path.join(bin, name), `#!${process.execPath}\n${body}`, { mode: 0o755 });

script(
	'pw-record',
	`const fs = require('node:fs');
const data = fs.readFileSync(${JSON.stringify(path.join(dir, 'mic.raw'))});
const chunk = 640;
const start = Date.now();
fs.writeFileSync(${JSON.stringify(path.join(dir, 'mic.start'))}, String(start));
let i = 0;
const tick = () => {
	while (start + (i * 20) <= Date.now()) {
		const at = i * chunk;
		process.stdout.write(at < data.length ? data.subarray(at, at + chunk) : Buffer.alloc(chunk));
		i++;
	}
	setTimeout(tick, 5);
};
tick();
`
);
script(
	'pw-play',
	`process.stdin.once('data', () => {
	require('node:fs').appendFileSync(${JSON.stringify(path.join(dir, 'played'))}, Date.now() + '\\n');
});
process.stdin.resume();
`
);
script(
	'claude',
	`const fs = require('node:fs');
const recordings = ${JSON.stringify(recordings)};
const counter = ${JSON.stringify(path.join(dir, 'next'))};
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
	// An interrupt also comes as a line: only a question gets an answer.
	if (JSON.parse(line).type !== 'user') return;
	const asked = Date.now();
	fs.appendFileSync(${JSON.stringify(path.join(dir, 'asked'))}, asked + '\\n');
	const n = Number(fs.readFileSync(counter, 'utf8'));
	fs.writeFileSync(counter, String(n + 1));
	const events = JSON.parse(fs.readFileSync(recordings[n % recordings.length], 'utf8'));
	for (const [t, o] of events) {
		setTimeout(() => process.stdout.write(JSON.stringify(o) + '\\n'), Math.max(0, t - (Date.now() - asked)));
	}
});
`
);

const realModels = path.join(
	process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
	'lull-sail',
	'models'
);
for (const xdg of ['config', 'data', 'state', 'cache']) {
	process.env[`XDG_${xdg.toUpperCase()}_HOME`] = path.join(dir, xdg);
	fs.mkdirSync(path.join(dir, xdg, 'lull-sail'), { recursive: true });
}
fs.symlinkSync(realModels, path.join(dir, 'data', 'lull-sail', 'models'));
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.LULL_SAIL_SOCKET = path.join(dir, 'daemon.sock');
fs.writeFileSync(
	path.join(dir, 'config', 'lull-sail', 'config.json'),
	JSON.stringify({
		sounds: false,
		notifications: false,
		ideasDir: path.join(dir, 'ideas'),
		listen: { engine: 'parakeet-v3', threads: Number(values.threads) },
		providers: { claude: { command: path.join(bin, 'claude'), ready: !values.cold } },
		speak: { enabled: true, voice: 'F1', threads: 2 }
	})
);

const { startDaemon } = await import('../src/engine/daemon.ts');
const played = path.join(dir, 'played');
const times = (file: string) =>
	fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(Number) : [];
const sounds = () => times(played);
const askedAt = () => times(path.join(dir, 'asked'));
const results: (number | null)[] = [];
const log: string[] = [];
for (let q = 0; q < questions; q++) {
	const daemon = await startDaemon({ input: { kind: 'mic' }, log: (l) => log.push(l) });
	const before = sounds().length;
	const askedBefore = askedAt().length;
	// When each phase began. Status events come at most every 40 ms.
	const phases: Record<string, number> = {};
	const unsubscribe = daemon.subscribe((e) => {
		if (e.event === 'status') phases[e.data.phase] ??= Date.now();
	});
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline && sounds().length === before) {
		await new Promise((r) => setTimeout(r, 100));
	}
	while (Date.now() < deadline && daemon.history(1).length === 0) {
		await new Promise((r) => setTimeout(r, 100));
	}
	const turns = daemon.history(1);
	unsubscribe();
	await daemon.stop();
	await new Promise((r) => setTimeout(r, 300));
	const micStart = Number(fs.readFileSync(path.join(dir, 'mic.start'), 'utf8'));
	fs.rmSync(path.join(dir, 'mic.start'));
	const sound = sounds()[before];
	const first = sound ? Math.round(sound - (micStart + speechEnd)) : null;
	results.push(first);
	const at = (t: number | undefined) => (t ? `${Math.round(t - (micStart + speechEnd))}` : '-');
	console.log(
		`question ${q + 1}: first sound ${first === null ? '-' : `${first} ms`} after it ended` +
			` (heard ${at(phases.capturing)}, asked ${at(askedAt()[askedBefore])}, reading ${at(phases.talking)})` +
			`, turn ${turns.map((t) => `${t.route} ${t.status}`).join(' ') || 'none'}`
	);
}
if (values.json) fs.writeFileSync(values.json, JSON.stringify({ results, log }));
fs.rmSync(dir, { recursive: true, force: true });
