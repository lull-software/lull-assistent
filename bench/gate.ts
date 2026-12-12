// Measures the gate on the benchmark corpus: how often it fires on ambient speech, how often it
// misses a request, and what the local model costs. Usage:
//   node bench/gate.ts <ollama-model|-> [stt-results.json] [--model-only]
// With '-' only the fixed rules run. With an STT results file the gate reads what that speech
// model heard instead of the reference text.
import fs from 'node:fs';
import { MODEL_SCHEMA, modelMessages, parseModelReply, ruleGate } from '../src/core/gate.ts';
import { wakeWords } from '../src/core/phrases.ts';
import type { GateVerdict } from '../src/core/types.ts';

interface Item {
	id: string;
	route: string;
	complete?: boolean;
	text: string;
	lang: string;
}
const [model, sttFile, flag] = process.argv.slice(2);
const modelOnly = flag === '--model-only' || sttFile === '--model-only';
const corpus: Item[] = JSON.parse(
	fs.readFileSync(new URL('./corpus.json', import.meta.url), 'utf8')
);
let items = corpus.map((c) => ({ ...c, input: c.text }));
if (sttFile && sttFile !== '--model-only') {
	const rows: { id: string; hyp: string }[] = JSON.parse(fs.readFileSync(sttFile, 'utf8')).rows;
	items = rows.map((r) => ({ ...corpus.find((c) => c.id === r.id)!, input: r.hyp }));
}
const wake = wakeWords(['lull']);
const useModel = model !== '-';

async function askModel(text: string): Promise<{ verdict: GateVerdict; ms: number }> {
	const t0 = performance.now();
	const res = await fetch('http://127.0.0.1:11434/api/chat', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			model,
			messages: modelMessages(text),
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

if (useModel) await askModel('warm up');
const rows = [];
let modelCalls = 0;
const modelMs: number[] = [];
for (const it of items) {
	let v: GateVerdict | 'model' = modelOnly ? 'model' : ruleGate(it.input, wake, useModel);
	if (v === 'model') {
		const r = await askModel(it.input);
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
	mode: modelOnly ? 'model only' : 'rules then model',
	input: sttFile && sttFile !== '--model-only' ? sttFile.split('/').pop() : 'reference text',
	items: rows.length,
	falseTriggers: `${neg.filter((r) => r.got !== 'none').length}/${neg.length}`,
	misses: `${pos.filter((r) => r.got === 'none').length}/${pos.length}`,
	wrongRoute: pos.filter((r) => r.got !== 'none' && r.got !== r.want).length,
	modelCalls,
	modelMsMedian: Math.round(median(modelMs))
};
console.log(JSON.stringify(summary));
if (process.env.GATE_DETAILS)
	for (const r of rows.filter((r) => r.got !== r.want)) console.log(JSON.stringify(r));
