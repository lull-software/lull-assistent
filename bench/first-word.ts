// Measures how long after a spoken question Lull starts to say the answer, on the daemon as it
// runs live: microphone, voice detection, listening model, gate, state machine, the Claude
// adapter and the voice. Usage:
//   node bench/first-word.ts --session <session.wav> --recordings <dir> [--questions 5]
//     [--offset 0] [--json <file>]
// Each question starts a daemon whose microphone is a stand-in that plays the question from
// bench/session.py's recording in real time. Claude is a stand-in that replays an answer
// recorded with `bench/answer.ts --record`, with its timing. The player is a stand-in that notes
// when the first sound arrives and plays nothing. The models and the local gate model are real.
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
		json: { type: 'string' }
	}
});
if (!values.session || !values.recordings) {
	throw new Error('Give --session <session.wav> and --recordings <dir>.');
}
const RATE = 16_000;
const LEAD_S = 1.5;
const questions = Number(values.questions);

// The question "Hey Lull, what is the capital of Australia", cut where its speech ends.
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
const recordings = fs
	.readdirSync(values.recordings)
	.filter((f) => f.endsWith('-tools.json'))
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
	`const fs = require('node:fs');
const spawned = Date.now();
let first = 0, bytes = 0;
process.stdin.on('data', (d) => { if (!first) first = Date.now(); bytes += d.length; });
process.stdin.on('end', () => {
	const until = (first || Date.now()) + (bytes / 4 / 44100) * 1000;
	setTimeout(() => {
		fs.appendFileSync(${JSON.stringify(path.join(dir, 'played.jsonl'))}, JSON.stringify({ spawned, first, bytes, end: Date.now() }) + '\\n');
		process.exit(0);
	}, Math.max(0, until - Date.now()));
});
process.on('SIGTERM', () => {
	fs.appendFileSync(${JSON.stringify(path.join(dir, 'played.jsonl'))}, JSON.stringify({ spawned, first, bytes, stopped: true }) + '\\n');
	process.exit(0);
});
`
);
script(
	'claude',
	`const fs = require('node:fs');
const start = Date.now();
const recordings = ${JSON.stringify(recordings)};
const counter = ${JSON.stringify(path.join(dir, 'next'))};
const n = Number(fs.readFileSync(counter, 'utf8'));
fs.writeFileSync(counter, String(n + 1));
const { exit, events } = JSON.parse(fs.readFileSync(recordings[n % recordings.length], 'utf8'));
process.stdin.resume();
for (const [t, o] of events) setTimeout(() => process.stdout.write(JSON.stringify(o) + '\\n'), Math.max(0, t - (Date.now() - start)));
setTimeout(() => process.exit(0), Math.max(0, exit - (Date.now() - start)));
`
);

const realModels = path.join(
	process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
	'lull-assistent',
	'models'
);
for (const xdg of ['config', 'data', 'state', 'cache']) {
	process.env[`XDG_${xdg.toUpperCase()}_HOME`] = path.join(dir, xdg);
	fs.mkdirSync(path.join(dir, xdg, 'lull-assistent'), { recursive: true });
}
fs.symlinkSync(realModels, path.join(dir, 'data', 'lull-assistent', 'models'));
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.LULL_ASSISTENT_SOCKET = path.join(dir, 'daemon.sock');
fs.writeFileSync(
	path.join(dir, 'config', 'lull-assistent', 'config.json'),
	JSON.stringify({
		sounds: false,
		notifications: false,
		ideasDir: path.join(dir, 'ideas'),
		listen: { engine: 'parakeet-v3', threads: 1 },
		providers: { claude: { command: path.join(bin, 'claude') } },
		speak: { enabled: true, voice: 'F1', threads: 2 }
	})
);

const { startDaemon } = await import('../src/engine/daemon.ts');
const played = path.join(dir, 'played.jsonl');
const talks = () =>
	fs.existsSync(played)
		? fs
				.readFileSync(played, 'utf8')
				.trim()
				.split('\n')
				.map((l) => JSON.parse(l))
		: [];
const results: (number | null)[] = [];
const log: string[] = [];
for (let q = 0; q < questions; q++) {
	const daemon = await startDaemon({ input: { kind: 'mic' }, log: (l) => log.push(l) });
	// The player notes the first sound when Lull is stopped, or once it played everything.
	const before = talks().length;
	const deadline = Date.now() + 30_000;
	while (Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 100));
		const { phase } = daemon.status();
		if (phase === 'talking' || phase === 'followup') {
			await new Promise((r) => setTimeout(r, 1500));
			break;
		}
	}
	const turns = daemon.history(1);
	await daemon.stop();
	await new Promise((r) => setTimeout(r, 300));
	const micStart = Number(fs.readFileSync(path.join(dir, 'mic.start'), 'utf8'));
	fs.rmSync(path.join(dir, 'mic.start'));
	const talk = talks()[before];
	const first = talk?.first ? Math.round(talk.first - (micStart + speechEnd)) : null;
	results.push(first);
	console.log(
		`question ${q + 1}: first sound ${first === null ? '-' : `${first} ms`} after it ended` +
			`, turn ${turns.map((t) => `${t.route} ${t.status}`).join(' ') || 'none'}`
	);
}
if (values.json) fs.writeFileSync(values.json, JSON.stringify({ results, talks: talks(), log }));
fs.rmSync(dir, { recursive: true, force: true });
