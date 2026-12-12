import { findIdeaOpener, findWake, hasHint, normalize, words, type WakeWords } from './phrases.ts';
import { ROUTES, type GateVerdict, type RouteId } from './types.ts';

// The gate decides, for each utterance heard while idle, whether the user is talking to the
// assistant. Three tiers, cheapest first: the wake word, fixed idea openers, then the local
// model, which only sees utterances that contain a hint word.

export const NONE: GateVerdict = { route: 'none', complete: false, by: 'none' };

/** Words needed after the opener before a request counts as complete. */
const COMPLETE_WORDS: Record<RouteId, number> = { ask: 3, idea: 5 };

/** A verdict from the fixed rules, or 'model' when only the local model can tell. */
export function ruleGate(text: string, wake: WakeWords, model: boolean): GateVerdict | 'model' {
	const hit = findWake(text, wake);
	if (hit) {
		const idea = findIdeaOpener(hit.rest);
		if (idea) return verdict('idea', idea, 'wake');
		return verdict('ask', hit.rest, 'wake');
	}
	const idea = findIdeaOpener(words(text));
	if (idea) return verdict('idea', idea, 'phrase');
	return model && hasHint(text, wake) ? 'model' : NONE;
}

function verdict(route: RouteId, rest: string[], by: GateVerdict['by']): GateVerdict {
	return { route, complete: rest.length >= COMPLETE_WORDS[route], by };
}

export const MODEL_SYSTEM = `You are the gate of a voice assistant named Lull. A microphone is always on, and you get one transcribed utterance at a time. Most speech is not for the assistant: conversations with other people, TV, videos, thinking out loud. Decide whether the speaker is talking to the assistant.

Routes:
- "ask": the speaker addresses the assistant, usually by its name ("Lull", "hey Lull"), with a question or a task.
- "idea": the speaker wants to capture an idea or a note: "I got an idea", "quick idea", "note to self", "write down", "remember that".
- "none": anything else.

Rules:
- A question or request to another person ("can you pass the salt", "what do you want for dinner") is "none" unless the assistant is named.
- Mentioning ideas in passing ("I have no idea", "that was a bad idea", "he had an idea") is "none".
- Remembering the past ("remember that time we...") is "none".
- "complete" is true when the utterance already holds the request or the idea itself, and false when it is only an opener ("hey Lull", "I got an idea").
- The transcript can contain recognition errors. "Lull" often comes out as "Lol", "Lo", "Low", "Law", "Halo" or "Hello". An utterance that opens with such a word and then asks a question or gives a task is for the assistant.`;

export interface PromptOptions {
	names?: string[];
	dutch?: boolean;
}

const DUTCH_RULES = `
- The speaker may also talk Dutch, and the same rules hold. In Dutch "lol" (fun) and "lul" are everyday words, so "Lol, dat was echt grappig" and "Lul niet zo" are "none". Small talk such as "Hallo, hoe gaat het" is "none". Mentioning ideas in passing ("ik heb geen idee", "dat is een slecht idee", "ze had een idee") is "none". "Onthoud dat ...", "noteer ..." and "schrijf op ..." capture a note, so they are "idea".`;

export function modelSystem({ names = [], dutch = false }: PromptOptions = {}): string {
	const other = names.filter((n) => normalize(n) !== 'lull').map((n) => `"${n}"`);
	const also = other.length
		? `\n- The user also calls the assistant ${other.join(' or ')}. The transcript may spell that name a little differently, and an utterance that opens with it is for the assistant.`
		: '';
	return `${MODEL_SYSTEM}${dutch ? DUTCH_RULES : ''}${also}\n\nAnswer with JSON only.`;
}

const SHOTS: [string, { route: GateVerdict['route']; complete: boolean }][] = [
	['Hey Lull, what time is it in Tokyo', { route: 'ask', complete: true }],
	['Could you grab the mail on your way in', { route: 'none', complete: false }],
	['I have no idea where he went', { route: 'none', complete: false }],
	['Remember that the plumber comes on Friday', { route: 'idea', complete: true }],
	['Remember that time we missed the train', { route: 'none', complete: false }],
	['Low, can you make me a packing list for camping', { route: 'ask', complete: true }],
	['Halo, what is the boiling point of water', { route: 'ask', complete: true }],
	['Hello, how are you doing today', { route: 'none', complete: false }],
	['She told me she has an idea for the wedding', { route: 'none', complete: false }],
	['Well, I think we should leave early', { route: 'none', complete: false }]
];

const DUTCH_SHOTS: typeof SHOTS = [
	['Hé Lull, hoeveel graden wordt het morgen in Gent', { route: 'ask', complete: true }],
	['Lol, wat een rare film was dat gisteren', { route: 'none', complete: false }],
	['Onthoud dat de huur op de eerste van de maand moet', { route: 'idea', complete: true }],
	['Hij had geen idee waar de sleutels lagen', { route: 'none', complete: false }],
	['Hallo, alles goed met je', { route: 'none', complete: false }]
];

export const MODEL_SCHEMA = {
	type: 'object',
	properties: {
		route: { type: 'string', enum: [...ROUTES, 'none'] },
		complete: { type: 'boolean' }
	},
	required: ['route', 'complete']
} as const;

export interface ChatMessage {
	role: 'system' | 'user' | 'assistant';
	content: string;
}

/** The same system prompt and examples every time, so the model server can reuse its cache. */
export function modelMessages(utterance: string, options: PromptOptions = {}): ChatMessage[] {
	const m: ChatMessage[] = [{ role: 'system', content: modelSystem(options) }];
	for (const [u, a] of options.dutch ? [...SHOTS, ...DUTCH_SHOTS] : SHOTS) {
		m.push({ role: 'user', content: u });
		m.push({ role: 'assistant', content: JSON.stringify(a) });
	}
	m.push({ role: 'user', content: utterance });
	return m;
}

/** Reads the model's JSON answer. Anything unexpected counts as "none". */
export function parseModelReply(raw: string): GateVerdict {
	let data: unknown;
	try {
		data = JSON.parse(raw);
	} catch {
		return { ...NONE, by: 'model' };
	}
	if (!data || typeof data !== 'object') return { ...NONE, by: 'model' };
	const { route, complete } = data as { route?: unknown; complete?: unknown };
	if (route !== 'ask' && route !== 'idea') return { ...NONE, by: 'model' };
	return { route, complete: complete === true, by: 'model' };
}
