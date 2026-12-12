import { MODEL_SCHEMA, modelMessages, parseModelReply } from '../core/gate.ts';
import type { Config } from '../core/config.ts';
import type { GateVerdict } from '../core/types.ts';

/** The local "dumb" model, through Ollama's API or any OpenAI-compatible server. */
export interface GateModel {
	readonly label: string;
	classify(text: string): Promise<GateVerdict>;
	/** Loads the model ahead of the first utterance, so that one is not slow. */
	warm(): Promise<void>;
}

/** names: what the user calls the assistant, as spokenNames gives them. */
export function createGateModel(gate: Config['gate'], names: string[] = []): GateModel | null {
	const { model } = gate;
	if (!model) return null;
	const base = gate.url.replace(/\/+$/, '');
	const call = async (text: string): Promise<string> => {
		const messages = modelMessages(text, names);
		const signal = AbortSignal.timeout(20_000);
		if (gate.api === 'ollama') {
			const res = await fetch(`${base}/api/chat`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				signal,
				body: JSON.stringify({
					model,
					messages,
					stream: false,
					format: MODEL_SCHEMA,
					think: false,
					keep_alive: gate.keepAlive,
					options: { temperature: 0, num_predict: 32 }
				})
			});
			const body = (await res.json()) as { message?: { content?: string }; error?: string };
			if (!res.ok || body.error) throw new Error(body.error ?? `Ollama answered ${res.status}`);
			return body.message?.content ?? '';
		}
		const res = await fetch(`${base}/v1/chat/completions`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			signal,
			body: JSON.stringify({
				model,
				messages,
				temperature: 0,
				max_tokens: 32,
				response_format: {
					type: 'json_schema',
					json_schema: { name: 'gate', schema: MODEL_SCHEMA, strict: true }
				}
			})
		});
		const body = (await res.json()) as {
			choices?: { message?: { content?: string } }[];
			error?: { message?: string };
		};
		if (!res.ok || body.error)
			throw new Error(body.error?.message ?? `The model server answered ${res.status}`);
		return body.choices?.[0]?.message?.content ?? '';
	};
	return {
		label: model,
		classify: async (text) => parseModelReply(await call(text)),
		warm: async () => {
			await call('warm up');
		}
	};
}
