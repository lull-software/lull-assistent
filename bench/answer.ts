// Times answers from Claude the way the daemon asks for them: when the CLI is up, its first
// words, its first whole sentence, its last words, its result and its exit. It asks real
// questions on the user's own subscription, two per run. Usage:
//   node bench/answer.ts [--runs 5] [--config ~/.config/lull-assistent/config.json] [--json f]
//     [--record dir]
// Each run asks one of five short questions twice, with the MCP tools from the config and
// without, in alternating order. The tools' socket points nowhere, so no tool reaches a daemon.
// --record saves each answer's events with their times, for bench/first-word.ts to play back.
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
import { claudeArgs, claudeParser, mcpConfig } from '../src/engine/providers/claude.ts';
import { runCli, type StreamParser } from '../src/engine/providers/provider.ts';

const QUESTIONS = [
	'Why is the sky blue?',
	'Waarom spinnen katten?',
	"What's the difference between a crocodile and an alligator?",
	'Hoe werkt een magnetron?',
	'How do bees make honey?'
];

const { values } = parseArgs({
	options: {
		runs: { type: 'string', default: '5' },
		config: { type: 'string', default: paths.config },
		json: { type: 'string' },
		record: { type: 'string' }
	}
});
const runs = Number(values.runs);
const { config } = parseConfig(JSON.parse(fs.readFileSync(values.config!, 'utf8')));
const options = config.providers.claude;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-answer-'));
fs.chmodSync(dir, 0o700);
const cwd = path.join(dir, 'workspace');
fs.mkdirSync(cwd);
const mcpFile = path.join(dir, 'claude-mcp.json');
fs.writeFileSync(mcpFile, JSON.stringify(mcpConfig(config.tools, path.join(dir, 'none.sock'))), {
	mode: 0o600
});
const mcp = { file: mcpFile, allowed: allowedTools(config.tools), t3: config.tools.t3 };
if (!hasTools(config.tools)) console.log('The config has no tools: both sides run without.');

interface Run {
	tools: boolean;
	question: string;
	up: number | null;
	first: number | null;
	sentence: number | null;
	last: number | null;
	result: number | null;
	exit: number;
	messages: number;
	sentences: number;
	error: string | null;
	events: [number, Record<string, unknown>][];
}

async function ask(question: string, tools: boolean): Promise<Run> {
	const request = {
		prompt: question,
		instructions: instructionsFor('ask', spokenNames(config.wakeWords)),
		resume: null,
		cwd
	};
	const t0 = performance.now();
	const at = () => Math.round(performance.now() - t0);
	const run: Run = {
		tools,
		question,
		up: null,
		first: null,
		sentence: null,
		last: null,
		result: null,
		exit: 0,
		messages: 0,
		sentences: 0,
		error: null,
		events: []
	};
	const parser = claudeParser(null);
	const timed: StreamParser = {
		event(o) {
			run.events.push([at(), o]);
			if (o.type === 'system' && o.subtype === 'init') run.up ??= at();
			if (o.type === 'result') run.result ??= at();
			const event = o.type === 'stream_event' ? (o.event as { type?: string }) : null;
			if (event?.type === 'message_start') run.messages++;
			parser.event(o);
		},
		text: parser.text,
		finish: parser.finish
	};
	const onText = (text: string) => {
		if (!text) return;
		run.first ??= at();
		run.last = at();
		// A sentence is whole once the next one has begun.
		if (run.sentence === null && sentences(plainSpeech(text)).length >= 2) run.sentence = at();
	};
	const cli = runCli(
		{ label: 'Claude', command: options.command },
		claudeArgs(options, request, tools && hasTools(config.tools) ? mcp : null),
		request.prompt,
		cwd,
		timed,
		onText
	);
	try {
		const reply = await cli.done;
		run.sentences = sentences(plainSpeech(reply.text)).length;
	} catch (e) {
		run.error = (e as Error).message;
	}
	run.exit = at();
	if (values.record) {
		fs.mkdirSync(values.record, { recursive: true });
		const name = `${all.length + 1}-${tools ? 'tools' : 'plain'}.json`;
		fs.writeFileSync(
			path.join(values.record, name),
			JSON.stringify({ exit: run.exit, events: run.events })
		);
	}
	return run;
}

const all: Run[] = [];
console.log(
	`load: ${os
		.loadavg()
		.map((l) => l.toFixed(2))
		.join(' ')}, cpus: ${os.cpus().length}`
);
for (let i = 0; i < runs; i++) {
	const question = QUESTIONS[i % QUESTIONS.length]!;
	const order = i % 2 ? [false, true] : [true, false];
	for (const tools of order) {
		const run = await ask(question, tools);
		all.push(run);
		console.log(
			`${tools ? 'tools' : 'plain'} up ${run.up} first ${run.first} sentence ${run.sentence} ` +
				`last ${run.last} result ${run.result} exit ${run.exit} ms, ` +
				`${run.messages} message(s), ${run.sentences} sentence(s)${run.error ? `, ERROR ${run.error}` : ''}`
		);
	}
}
fs.rmSync(dir, { recursive: true, force: true });
if (values.json) {
	fs.writeFileSync(
		values.json,
		JSON.stringify(
			all.map(({ events, ...r }) => r),
			null,
			1
		)
	);
}

const stat = (xs: (number | null)[]) => {
	const s = xs.filter((x): x is number => x !== null).sort((a, b) => a - b);
	if (!s.length) return '-';
	const mid = Math.floor(s.length / 2);
	const median = s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
	return `${median} (${s[0]}-${s.at(-1)})`;
};
for (const tools of [true, false]) {
	const rows = all.filter((r) => r.tools === tools && !r.error);
	const errors = all.filter((r) => r.tools === tools && r.error).length;
	console.log(`\n${tools ? 'With tools' : 'Without tools'}: ${rows.length} runs, ${errors} errors`);
	console.log(`  CLI up          ${stat(rows.map((r) => r.up))} ms`);
	console.log(`  first words     ${stat(rows.map((r) => r.first))} ms`);
	console.log(`  first sentence  ${stat(rows.map((r) => r.sentence))} ms`);
	console.log(`  last words      ${stat(rows.map((r) => r.last))} ms`);
	console.log(`  result          ${stat(rows.map((r) => r.result))} ms`);
	console.log(`  exit            ${stat(rows.map((r) => r.exit))} ms`);
	console.log(
		`  exit - sentence ${stat(rows.map((r) => (r.sentence === null ? null : r.exit - r.sentence)))} ms`
	);
}
