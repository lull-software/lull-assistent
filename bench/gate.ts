// Measures the gate on the benchmark corpus: how often it fires on ambient speech, how often it
// misses a request, and what the local model costs. Usage:
//   node bench/gate.ts <ollama-model|-> [stt-results.json] [--model-only] [--corpus <file>] [--dutch]
// With '-' only the fixed rules run. With an STT results file the gate reads what that speech
// model heard instead of the reference text. An item with a "name" is judged with that name
// added to "sail", as a user who typed it in Settings would have it. --dutch judges as Sail does
// when its listening model hears Dutch. A "short" item is a reply such as "ja, doe maar": it
// counts as right when the phrase lists read it as the reply it expects.
import fs from 'node:fs';
import { MODEL_SCHEMA, modelMessages, parseModelReply, ruleGate } from '../src/core/gate.ts';
import {
	endsWithSendPhrase,
	isCancel,
	isCloser,
	isNo,
	isYes,
	spokenNames,
	wakeWords
} from '../src/core/phrases.ts';
import type { GateVerdict } from '../src/core/types.ts';

interface Item {
	id: string;
	route: string;
	complete?: boolean;
	text: string;
	lang: string;
	name?: string;
	expect?: string;
}
const args = process.argv.slice(2);
const dutchAt = args.indexOf('--dutch');
const dutch = dutchAt >= 0 && args.splice(dutchAt, 1).length > 0;
const corpusAt = args.indexOf('--corpus');
const corpusFile =
	corpusAt >= 0 ? args.splice(corpusAt, 2)[1]! : new URL('./corpus.json', import.meta.url);
const [model, sttFile, flag] = args;
const modelOnly = flag === '--model-only' || sttFile === '--model-only';
const data = JSON.parse(fs.readFileSync(corpusFile, 'utf8')) as Item[] | { items: Item[] };
const corpus = Array.isArray(data) ? data : data.items;
let items = corpus.map((c) => ({ ...c, input: c.text }));
if (sttFile && sttFile !== '--model-only') {
	const rows: { id: string; hyp: string }[] = JSON.parse(fs.readFileSync(sttFile, 'utf8')).rows;
	items = rows
		.filter((r) => corpus.some((c) => c.id === r.id))
		.map((r) => ({ ...corpus.find((c) => c.id === r.id)!, input: r.hyp }));
}
const namesOf = (it: Item) => (it.name ? ['sail', it.name] : ['sail']);
const useModel = model !== '-';

async function askModel(
	text: string,
	names: string[]
): Promise<{ verdict: GateVerdict; ms: number }> {
	const t0 = performance.now();
	const res = await fetch('http://127.0.0.1:11434/api/chat', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			model,
			messages: modelMessages(text, { names: spokenNames(names), dutch }),
			stream: false,
			format: MODEL_SCHEMA,
			think: false,
			keep_alive: '30m',
			options: { temperature: 0, num_predict: 32 }
		})
	});
	const body = (await res.json()) as { message?: { content: string }; error?: string };
	if (body.error) throw new Error(body.error);
	return { verdict: parseModelReply(body.message!.content), ms: performance.now() - t0 };
}

if (useModel) await askModel('warm up', ['sail']);
const wake = wakeWords(['sail']);
const replyOf = (text: string) =>
	isYes(text, wake)
		? 'yes'
		: isNo(text, wake)
			? 'no'
			: isCloser(text, wake)
				? 'closer'
				: isCancel(text, wake)
					? 'cancel'
					: endsWithSendPhrase(text)
						? 'send'
						: 'nothing';
const replies = items
	.filter((it) => it.route === 'short')
	.map((it) => ({ id: it.id, input: it.input, want: it.expect, got: replyOf(it.input) }));
items = items.filter((it) => it.route !== 'short');

const rows = [];
let modelCalls = 0;
const modelMs: number[] = [];
for (const it of items) {
	const names = namesOf(it);
	let v: GateVerdict | 'model' = modelOnly
		? 'model'
		: ruleGate(it.input, wakeWords(names), useModel);
	if (v === 'model') {
		const r = await askModel(it.input, names);
		modelCalls++;
		modelMs.push(r.ms);
		v = r.verdict;
	}
	rows.push({ id: it.id, lang: it.lang, input: it.input, want: it.route, got: v.route, by: v.by });
}
const neg = rows.filter((r) => r.want === 'none');
const pos = rows.filter((r) => r.want !== 'none');
const median = (xs: number[]) =>
	xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]! : 0;
const summary = {
	model: useModel ? model : 'rules only',
	mode: (modelOnly ? 'model only' : 'rules then model') + (dutch ? ', Dutch' : ''),
	input: sttFile && sttFile !== '--model-only' ? sttFile.split('/').pop() : 'reference text',
	items: rows.length,
	falseTriggers: `${neg.filter((r) => r.got !== 'none').length}/${neg.length}`,
	misses: `${pos.filter((r) => r.got === 'none').length}/${pos.length}`,
	wrongRoute: pos.filter((r) => r.got !== 'none' && r.got !== r.want).length,
	modelCalls,
	modelMsMedian: Math.round(median(modelMs)),
	...(replies.length && {
		replies: `${replies.filter((r) => r.got === r.want).length}/${replies.length}`
	})
};
console.log(JSON.stringify(summary));
if (process.env.GATE_DETAILS)
	for (const r of [...rows, ...replies].filter((r) => r.got !== r.want))
		console.log(JSON.stringify(r));
