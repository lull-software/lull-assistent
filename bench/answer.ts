// Times answers from Claude the way the daemon asks for them: first words, first whole sentence,
// last words and result, from the moment the question is sent. It asks real questions on the
// user's own subscription, three per round. Usage:
//   node bench/answer.ts [--rounds 5] [--config ~/.config/lull-sail/config.json] [--json f]
//     [--record dir] [--idle 60]
// Each round asks one of five short questions of a Claude Code started for it ("cold") and of one
// that started four seconds earlier ("ready"), in alternating order, and then a follow-up of the
// ready one. The MCP tools come from the config. Their socket points nowhere, so no tool reaches a
// daemon. --record saves each answer's events with their times, for bench/first-word.ts.
// --idle asks nothing: it measures the memory and CPU of a Claude Code that waits, for that many
// seconds after ten seconds of starting up.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseConfig } from '../src/core/config.ts';
import { spokenNames } from '../src/core/phrases.ts';
import { instructionsFor } from '../src/core/prompts.ts';
import { plainSpeech, sentences } from '../src/core/spoken.ts';
import { allowedTools, hasTools } from '../src/core/tools.ts';
import { paths } from '../src/engine/paths.ts';
import { onPath } from '../src/engine/proc.ts';
import { startClaude, type ClaudeProcess } from '../src/engine/providers/claude-process.ts';
import { claudeArgs, claudeParser, mcpConfig } from '../src/engine/providers/claude.ts';

const QUESTIONS = [
	['Why is the sky blue?', 'And why is it red at sunset?'],
	['Waarom spinnen katten?', 'En doen leeuwen dat ook?'],
	["What's the difference between a crocodile and an alligator?", 'Which one is bigger?'],
	['Hoe werkt een magnetron?', 'En waarom mag er geen metaal in?'],
	['How do bees make honey?', 'And how long does it keep?']
] as const;
const START_MS = 4000;
const SIDES = ['cold', 'ready', 'followup'] as const;
type Side = (typeof SIDES)[number];

const { values } = parseArgs({
	options: {
		rounds: { type: 'string', default: '5' },
		config: { type: 'string', default: paths.config },
		json: { type: 'string' },
		record: { type: 'string' },
		idle: { type: 'string' }
	}
});
const { config } = parseConfig(JSON.parse(fs.readFileSync(values.config!, 'utf8')));
const options = config.providers.claude;
const binary = onPath(options.command);
if (!binary) throw new Error(`"${options.command}" is not on PATH.`);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-answer-'));
fs.chmodSync(dir, 0o700);
const cwd = path.join(dir, 'workspace');
fs.mkdirSync(cwd);
const mcpFile = path.join(dir, 'claude-mcp.json');
fs.writeFileSync(mcpFile, JSON.stringify(mcpConfig(config.tools, path.join(dir, 'none.sock'))), {
	mode: 0o600
});
const mcp = hasTools(config.tools)
	? {
			file: mcpFile,
			allowed: allowedTools(config.tools),
			t3: config.tools.t3,
			desktop: config.tools.desktop
		}
	: null;
const instructions = instructionsFor('ask', spokenNames(config.wakeWords));
const start = () =>
	startClaude(binary, claudeArgs(options, { instructions, resume: null }, mcp), cwd, null);

interface Run {
	side: Side;
	question: string;
	first: number | null;
	sentence: number | null;
	last: number | null;
	result: number | null;
	messages: number;
	sentences: number;
	error: string | null;
}
const all: Run[] = [];

async function ask(claude: ClaudeProcess, side: Side, question: string, t0 = performance.now()) {
	const at = () => Math.round(performance.now() - t0);
	const events: [number, Record<string, unknown>][] = [];
	const run: Run = {
		side,
		question,
		first: null,
		sentence: null,
		last: null,
		result: null,
		messages: 0,
		sentences: 0,
		error: null
	};
	const parser = claudeParser(null);
	const event = (o: Record<string, unknown>) => {
		events.push([at(), o]);
		if (o.type === 'stream_event' && (o.event as { type?: string }).type === 'message_start') {
			run.messages++;
		}
		parser.event(o);
	};
	const onText = (text: string) => {
		if (!text) return;
		run.first ??= at();
		run.last = at();
		// A sentence is whole once the next one has begun.
		if (run.sentence === null && sentences(plainSpeech(text)).length >= 2) run.sentence = at();
	};
	try {
		const reply = await claude.ask(question, { ...parser, event }, onText).done;
		run.result = at();
		// An answer of one sentence can be read once it is in.
		run.sentence ??= run.result;
		run.sentences = sentences(plainSpeech(reply.text)).length;
	} catch (e) {
		run.error = (e as Error).message;
	}
	all.push(run);
	console.log(
		`${side.padEnd(8)} first ${run.first} sentence ${run.sentence} last ${run.last} ` +
			`result ${run.result} ms, ${run.messages} message(s), ${run.sentences} sentence(s)` +
			(run.error ? `, ERROR ${run.error}` : '')
	);
	if (values.record) {
		fs.mkdirSync(values.record, { recursive: true });
		const n = all.filter((r) => r.side === side).length;
		fs.writeFileSync(path.join(values.record, `${n}-${side}.json`), JSON.stringify(events));
	}
}

/** Every process started from this one: Claude Code, its MCP servers and what they started. */
const tree = (pid: number): number[] => {
	const children = fs.readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8').split(' ');
	return [pid, ...children.filter(Boolean).map(Number).flatMap(tree)];
};
const sample = () =>
	tree(process.pid)
		.slice(1)
		.map((pid) => {
			const pss = /^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))!;
			const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ');
			return { mb: Number(pss[1]) / 1024, cpu: (Number(stat[11]) + Number(stat[12])) / 100 };
		})
		.reduce((a, b) => ({ mb: a.mb + b.mb, cpu: a.cpu + b.cpu }), { mb: 0, cpu: 0 });
if (values.idle) {
	const seconds = Number(values.idle);
	const claude = start();
	await new Promise((r) => setTimeout(r, 10_000));
	const before = sample();
	await new Promise((r) => setTimeout(r, seconds * 1000));
	const after = sample();
	claude.close();
	fs.rmSync(dir, { recursive: true, force: true });
	console.log(
		`waiting: ${Math.round(after.mb)} MB (PSS), ` +
			`${(((after.cpu - before.cpu) / seconds) * 100).toFixed(2)}% of a core over ${seconds} s`
	);
	process.exit(0);
}

const load = os.loadavg().map((l) => l.toFixed(2));
console.log(`load: ${load.join(' ')}, cpus: ${os.cpus().length}`);
for (let i = 0; i < Number(values.rounds); i++) {
	const [question, next] = QUESTIONS[i % QUESTIONS.length]!;
	const cold = async () => {
		const t0 = performance.now();
		const claude = start();
		await ask(claude, 'cold', question, t0);
		claude.close();
	};
	const ready = async () => {
		const claude = start();
		await new Promise((r) => setTimeout(r, START_MS));
		await ask(claude, 'ready', question);
		await ask(claude, 'followup', next);
		claude.close();
	};
	for (const side of i % 2 ? [ready, cold] : [cold, ready]) await side();
}
fs.rmSync(dir, { recursive: true, force: true });
if (values.json) fs.writeFileSync(values.json, JSON.stringify(all, null, 1));

const stat = (xs: (number | null)[]) => {
	const s = xs.filter((x): x is number => x !== null).sort((a, b) => a - b);
	if (!s.length) return '-';
	const mid = Math.floor(s.length / 2);
	const median = s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
	return `${median} (${s[0]}-${s.at(-1)})`;
};
for (const side of SIDES) {
	const rows = all.filter((r) => r.side === side && !r.error);
	const errors = all.filter((r) => r.side === side && r.error).length;
	console.log(`\n${side}: ${rows.length} answers, ${errors} errors`);
	console.log(`  first words     ${stat(rows.map((r) => r.first))} ms`);
	console.log(`  first sentence  ${stat(rows.map((r) => r.sentence))} ms`);
	console.log(`  last words      ${stat(rows.map((r) => r.last))} ms`);
	console.log(`  result          ${stat(rows.map((r) => r.result))} ms`);
}
