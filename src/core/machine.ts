import {
	isBackchannel,
	isCancel,
	isCloser,
	isEcho,
	isHush,
	isNo,
	isYes,
	endsWithSendPhrase,
	words,
	type WakeWords
} from './phrases.ts';
import { languageOf, quietReply, readable, spokenAnswer, type Lang } from './spoken.ts';
import { readsOutside, runsUnasked } from './tools.ts';
import type {
	GateVerdict,
	ProviderId,
	Question,
	RouteId,
	Turn,
	TurnError,
	TurnStatus,
	Utterance
} from './types.ts';

// The assistant as a pure state machine: step(state, event) returns the next state and the
// effects the daemon must carry out (open the mic, play a sound, run a provider, ...).
// Nothing in here touches audio, processes, files or clocks.

export interface MachineSettings {
	/** The assistant's names, which may come before any reply ("Sail, stop"). */
	wake: WakeWords;
	provider: ProviderId;
	/** Read the answer to a spoken request aloud. */
	speak: boolean;
	/**
	 * Speech pauses the voice, and a request said over it is the next one. Only where the voice
	 * does not reach the microphone.
	 */
	talkOver: boolean;
	/** Silence after the last speech before a captured request is sent. */
	endSilenceMs: number;
	/** How long to wait for the request after an opener such as "hey Sail". */
	openerWaitMs: number;
	/** The longest one capture may run. */
	maxCaptureMs: number;
	/** How long after a reply speech counts as a follow-up without the wake word. 0 turns it off. */
	followUpMs: number;
	/** How long after its last turn a conversation's provider session is resumed. */
	conversationMs: number;
}

/** Speech that started gets this long to be transcribed before a timer may end the capture. */
const HEARD_WAIT_MS = 20_000;
/** After this many pauses for its own voice, an answer no longer pauses: the echo is not removed. */
const MAX_MISSES = 2;
/** How long a question waits for the user's answer before it counts as no. */
export const QUESTION_MS = 60_000;

export interface Conversation {
	id: string;
	route: RouteId;
	provider: ProviderId;
	sessionId: string | null;
	lastAt: number;
	turns: number;
	/** A tool brought in outside text, so tools that change something ask again. */
	readOutside: boolean;
}

export interface Draft {
	id: string;
	conversationId: string;
	route: RouteId;
	utterances: Utterance[];
	/** False while only an opener ("I got an idea") was heard. */
	hasContent: boolean;
	startedAt: number;
	/** A question goes to the provider at the first pause. Its answer waits for the end silence. */
	early: Early | null;
}

export interface Early {
	turn: Turn;
	reply: string;
	sessionId: string | null;
	readOutside: boolean;
	/** Whole sentences of the reply handed to the voice to make ahead. */
	prepared: number;
	/** Tool questions and the end of the answer, applied once the user is done. */
	held: Event[];
}

export interface Reading {
	/** The sentences of the provider's current message that Sail has said. */
	said: string[];
	talk: string | null;
	/** The user stopped the voice: the rest of the answer is only shown. */
	hushed: boolean;
	/** The user started talking over the voice. */
	paused: boolean;
	/** Pauses that were Sail's own voice or noise. */
	misses: number;
}

export type Phase =
	| { kind: 'listening' }
	| { kind: 'capturing'; draft: Draft }
	| {
			kind: 'thinking';
			turn: Turn;
			question: Question | null;
			reading: Reading | null;
			/** The provider's session as soon as it tells, so a turn cut short can be resumed. */
			sessionId: string | null;
			readOutside: boolean;
	  }
	| { kind: 'followup'; conversationId: string; route: RouteId; until: number }
	/** After an answer, the follow-up opens once Sail is done. `conversation` is null for a sample. */
	| {
			kind: 'talking';
			id: string;
			conversation: { id: string; route: RouteId } | null;
			/** What Sail says, to tell its own voice in the microphone from the user. */
			said: string;
			paused: boolean;
			misses: number;
	  };

export interface State {
	muted: boolean;
	phase: Phase;
	/** The latest conversation per route; resumed while fresh. */
	conversations: Partial<Record<RouteId, Conversation>>;
	lastTurn: Turn | null;
	settings: MachineSettings;
}

export type TimerName = 'capture' | 'followup' | 'question' | 'resume';
export type Sound = 'wake' | 'done' | 'error' | 'cancel';

export type Event =
	| { type: 'mute' }
	| { type: 'unmute' }
	| { type: 'toggle' }
	| { type: 'settings'; settings: MachineSettings }
	| { type: 'speechStart' }
	| { type: 'heard'; utterance: Utterance; verdict: GateVerdict | null }
	/** `aloud`: start a conversation with it as if it was spoken, read aloud and with a follow-up. */
	| { type: 'typed'; text: string; route: RouteId; aloud?: boolean }
	| { type: 'timeout'; timer: TimerName }
	| { type: 'transcribed'; turnId: string; text: string }
	| { type: 'replyDelta'; turnId: string; text: string; sessionId?: string | null }
	| { type: 'replyDone'; turnId: string; text: string; sessionId: string | null }
	| { type: 'replyFailed'; turnId: string; error: TurnError }
	| { type: 'ask'; id: string; title: string; detail: string; tool?: string }
	| { type: 'toolUsed'; turnId: string; name: string }
	| { type: 'answer'; allow: boolean }
	| { type: 'cancel' }
	/** Sail finished saying something, or could not say it. */
	| { type: 'spoken'; id: string }
	| { type: 'preview'; text: string };

export type Effect =
	| { type: 'mic'; on: boolean }
	| { type: 'sound'; sound: Sound }
	| { type: 'timer'; timer: TimerName; at: number }
	| { type: 'clearTimer'; timer: TimerName }
	/** Transcribe the utterances again with the accurate model (unless typed), then ask the provider. */
	| { type: 'run'; turn: Turn; utteranceIds: number[]; resume: string | null }
	| { type: 'abort'; turnId: string }
	/** A turn ended (done, failed or cancelled): record it, save the note, notify. */
	| { type: 'finished'; turn: Turn }
	/** The daemon may drop the audio of these utterances. */
	| { type: 'release'; utteranceIds: number[] }
	| { type: 'asked'; question: Question }
	| { type: 'answered'; id: string; allow: boolean; reason: string }
	/**
	 * Say this aloud. While `more`, more text for the same talk follows. Once the last of it was
	 * said, send `spoken` with the id. `lang` is for sentences that do not show their language.
	 */
	| { type: 'speak'; id: string; text: string; more: boolean; lang: Lang }
	/** `over`: the user talked over it, so what the microphone hears now is the user. */
	| { type: 'hush'; id: string; over?: boolean }
	/** Go quiet now. On resume, say again the sentence that was cut off. */
	| { type: 'pause'; id: string }
	| { type: 'resume'; id: string }
	/** Make these sentences now: a `speak` with them soon after plays them without the wait. */
	| { type: 'prepare'; text: string; lang: Lang };

export interface Ctx {
	now: number;
	newId: () => string;
}

export interface Step {
	state: State;
	effects: Effect[];
}

export function initialState(settings: MachineSettings, muted: boolean): State {
	return { muted, phase: { kind: 'listening' }, conversations: {}, lastTurn: null, settings };
}

/** Effects that bring the outside world in line with a freshly started state. */
export function startEffects(state: State): Effect[] {
	return [{ type: 'mic', on: !state.muted }];
}

export function step(state: State, event: Event, ctx: Ctx): Step {
	const held = early(state, event);
	if (held) return held;
	switch (event.type) {
		case 'mute':
			return mute(state);
		case 'unmute':
			return state.muted
				? { state: { ...state, muted: false }, effects: [mic(true)] }
				: same(state);
		case 'toggle':
			return state.muted ? step(state, { type: 'unmute' }, ctx) : mute(state);
		case 'settings':
			return same({ ...state, settings: event.settings });
		case 'speechStart':
			return speechStart(state, ctx);
		case 'heard':
			return heard(state, event.utterance, event.verdict, ctx);
		case 'typed':
			return typed(state, event, ctx);
		case 'timeout':
			return timeout(state, event.timer, ctx);
		case 'transcribed':
			return updateTurn(state, event.turnId, (t) => ({
				...t,
				request: event.text,
				status: 'thinking'
			}));
		case 'replyDelta':
			return replyDelta(state, event.turnId, event.text, event.sessionId ?? null, ctx);
		case 'replyDone':
			return replyDone(state, event.turnId, event.text, event.sessionId, ctx);
		case 'replyFailed':
			return replyFailed(state, event.turnId, event.error, ctx);
		case 'ask':
			return ask(state, event, ctx);
		case 'toolUsed': {
			const { phase } = state;
			if (phase.kind !== 'thinking' || phase.turn.id !== event.turnId) return same(state);
			if (!readsOutside(event.name)) return same(state);
			return same({ ...state, phase: { ...phase, readOutside: true } });
		}
		case 'answer':
			return answer(state, event.allow, event.allow ? '' : 'The user said no.');
		case 'cancel':
			return cancel(state, ctx);
		case 'spoken':
			return spoken(state, event.id, ctx);
		case 'preview':
			return preview(state, event.text, ctx);
	}
}

function same(state: State): Step {
	return { state, effects: [] };
}

function mic(on: boolean): Effect {
	return { type: 'mic', on };
}

function release(ids: number[]): Effect[] {
	return ids.length ? [{ type: 'release', utteranceIds: ids }] : [];
}

function mute(state: State): Step {
	if (state.muted) return same(state);
	const { phase } = state;
	const effects: Effect[] = [mic(false)];
	let next: Phase = phase;
	if (phase.kind === 'capturing') {
		effects.push(...dropEarly(phase.draft, 'Sail was muted.'));
		effects.push({ type: 'clearTimer', timer: 'capture' });
		effects.push(...release(phase.draft.utterances.map((u) => u.id)));
		next = { kind: 'listening' };
	} else if (phase.kind === 'followup') {
		effects.push({ type: 'clearTimer', timer: 'followup' });
		next = { kind: 'listening' };
	} else if (phase.kind === 'talking') {
		effects.push({ type: 'hush', id: phase.id });
		next = { kind: 'listening' };
	} else if (phase.kind === 'thinking' && phase.reading) {
		if (phase.reading.talk) effects.push({ type: 'hush', id: phase.reading.talk });
		next = { ...phase, reading: null };
	}
	// A turn that is thinking keeps running: muting closes the mic, it does not drop the answer.
	return { state: { ...state, muted: true, phase: next }, effects };
}

function speechStart(state: State, ctx: Ctx): Step {
	const { phase } = state;
	const over = overable(state);
	if (over && !over.paused && over.misses < MAX_MISSES) {
		return {
			state: setOver(state, { paused: true }),
			effects: [
				{ type: 'pause', id: over.id },
				{ type: 'timer', timer: 'resume', at: ctx.now + HEARD_WAIT_MS }
			]
		};
	}
	if (phase.kind === 'capturing') {
		// Hold off sending while the user is still talking, but never past the capture limit.
		const at = Math.min(
			ctx.now + HEARD_WAIT_MS,
			phase.draft.startedAt + state.settings.maxCaptureMs
		);
		return { state, effects: [{ type: 'timer', timer: 'capture', at }] };
	}
	if (phase.kind === 'followup') {
		const until = Math.max(phase.until, ctx.now + HEARD_WAIT_MS);
		return {
			state: { ...state, phase: { ...phase, until } },
			effects: [{ type: 'timer', timer: 'followup', at: until }]
		};
	}
	return same(state);
}

function heard(state: State, u: Utterance, verdict: GateVerdict | null, ctx: Ctx): Step {
	const { phase } = state;
	const { wake } = state.settings;
	const text = u.text.trim();
	if (state.muted) return { state, effects: release([u.id]) };

	if (phase.kind === 'listening') {
		if (!verdict || verdict.route === 'none') return { state, effects: release([u.id]) };
		return startCapture(state, verdict.route, u, verdict.complete, null, ctx);
	}

	if (phase.kind === 'capturing') {
		const { draft } = phase;
		if (!text) return { state, effects: [captureTimer(state, draft, ctx), ...release([u.id])] };
		if (isCancel(text, wake)) return cancel(state, ctx, [u.id]);
		const grown: Draft = { ...draft, utterances: [...draft.utterances, u], hasContent: true };
		if (endsWithSendPhrase(text)) return dispatch(state, grown, ctx);
		const sent = sendEarly(state, grown, ctx);
		return {
			state: { ...state, phase: { kind: 'capturing', draft: sent.draft } },
			effects: [captureTimer(state, grown, ctx), ...sent.effects]
		};
	}

	if (phase.kind === 'talking') {
		if (isHush(text, wake)) {
			return {
				state: { ...state, phase: { kind: 'listening' } },
				effects: [{ type: 'hush', id: phase.id }, ...release([u.id])]
			};
		}
		// Without talking over, Sail hears itself while it talks, and only "stop" counts.
		if (overable(state)) return talkedOver(state, u, verdict, ctx);
		return { state, effects: release([u.id]) };
	}

	if (phase.kind === 'thinking') {
		if (phase.reading?.talk) {
			if (isHush(text, wake)) return hushReading(state, phase, [u.id]);
			if (overable(state)) return talkedOver(state, u, verdict, ctx);
			return { state, effects: release([u.id]) };
		}
		if (text && isCancel(text, wake)) return cancel(state, ctx, [u.id]);
		if (phase.question && (isYes(text, wake) || isNo(text, wake))) {
			const allow = isYes(text, wake);
			const answered = answer(state, allow, allow ? '' : 'The user said no.');
			return { state: answered.state, effects: [...answered.effects, ...release([u.id])] };
		}
		return { state, effects: release([u.id]) };
	}

	// Follow-up window: speech continues the conversation without the wake word, unless the gate
	// heard a trigger for the other route, or the user just says thanks.
	if (!text) return { state, effects: release([u.id]) };
	if (isCloser(text, wake) || isCancel(text, wake)) {
		return {
			state: { ...state, phase: { kind: 'listening' } },
			effects: [{ type: 'clearTimer', timer: 'followup' }, ...release([u.id])]
		};
	}
	const otherRoute = verdict && verdict.route !== 'none' && verdict.route !== phase.route;
	const route = otherRoute ? (verdict.route as RouteId) : phase.route;
	const conversationId = otherRoute ? null : phase.conversationId;
	const started = startCapture(
		state,
		route,
		u,
		otherRoute ? verdict.complete : true,
		conversationId,
		ctx
	);
	return {
		state: started.state,
		effects: [{ type: 'clearTimer', timer: 'followup' }, ...started.effects]
	};
}

function captureTimer(state: State, draft: Draft, ctx: Ctx): Effect {
	const wait = draft.hasContent ? state.settings.endSilenceMs : state.settings.openerWaitMs;
	const at = Math.min(ctx.now + wait, draft.startedAt + state.settings.maxCaptureMs);
	return { type: 'timer', timer: 'capture', at };
}

/**
 * The conversation a new turn joins, or null for a new one. A follow-up continues its own
 * conversation. A new question continues a recent one, so "how many people live there?" works
 * a minute later. A new idea is always a new note.
 */
function conversationFor(state: State, route: RouteId, ctx: Ctx, wanted: string | null) {
	const current = state.conversations[route];
	if (!current || current.provider !== state.settings.provider) return null;
	if (current.id === wanted) return current;
	if (route === 'idea') return null;
	return ctx.now - current.lastAt <= state.settings.conversationMs ? current : null;
}

function startCapture(
	state: State,
	route: RouteId,
	u: Utterance,
	complete: boolean,
	conversationId: string | null,
	ctx: Ctx
): Step {
	const conversation = conversationFor(state, route, ctx, conversationId);
	const draft: Draft = {
		id: ctx.newId(),
		conversationId: conversation?.id ?? ctx.newId(),
		route,
		utterances: [u],
		hasContent: complete,
		startedAt: ctx.now,
		early: null
	};
	const sent = sendEarly(state, draft, ctx);
	return {
		state: { ...state, phase: { kind: 'capturing', draft: sent.draft } },
		effects: [{ type: 'sound', sound: 'wake' }, captureTimer(state, draft, ctx), ...sent.effects]
	};
}

/**
 * Asks the provider while the user may still go on, so the answer is under way when the end
 * silence is over. More words start it again with the whole request. Ideas wait: they are long,
 * and nobody waits for one.
 */
function sendEarly(state: State, draft: Draft, ctx: Ctx): { draft: Draft; effects: Effect[] } {
	if (draft.route !== 'ask' || !draft.hasContent) return { draft, effects: [] };
	const effects = dropEarly(draft, 'The user said more.');
	const turn = newTurn(state, draft, draft.early ? ctx.newId() : draft.id);
	const prior = continued(state, turn);
	effects.push({
		type: 'run',
		turn,
		utteranceIds: draft.utterances.map((u) => u.id),
		// The run that was stopped heard the start already, and its Claude Code is up.
		resume: draft.early?.sessionId ?? prior?.sessionId ?? null
	});
	const run: Early = {
		turn,
		reply: '',
		sessionId: null,
		readOutside: prior?.readOutside ?? false,
		prepared: 0,
		held: []
	};
	return { draft: { ...draft, early: run }, effects };
}

function dropEarly(draft: Draft, reason: string): Effect[] {
	if (!draft.early) return [];
	const asks = draft.early.held.filter((e) => e.type === 'ask');
	return [
		{ type: 'abort', turnId: draft.early.turn.id },
		...asks.map((e): Effect => ({ type: 'answered', id: e.id, allow: false, reason }))
	];
}

export function workingOn(state: State): Turn | null {
	const { phase } = state;
	if (phase.kind === 'thinking') return phase.turn;
	if (phase.kind === 'capturing') return phase.draft.early?.turn ?? null;
	return null;
}

function early(state: State, event: Event): Step | null {
	const { phase } = state;
	if (phase.kind !== 'capturing' || !phase.draft.early) return null;
	const run = phase.draft.early;
	const keep = (change: Partial<Early>, effects: Effect[] = []): Step => ({
		state: {
			...state,
			phase: { ...phase, draft: { ...phase.draft, early: { ...run, ...change } } }
		},
		effects
	});
	if (event.type === 'ask') return keep({ held: [...run.held, event] });
	if (!('turnId' in event) || event.turnId !== run.turn.id) return null;
	switch (event.type) {
		case 'transcribed':
			return keep({ turn: { ...run.turn, request: event.text, status: 'thinking' } });
		case 'toolUsed':
			return keep({ readOutside: run.readOutside || readsOutside(event.name) });
		case 'replyDone':
		case 'replyFailed':
			return keep({ held: [...run.held, event] });
		case 'replyDelta': {
			const sessionId = event.sessionId ?? run.sessionId;
			const fresh = !event.text.startsWith(run.reply);
			const prepared = fresh ? 0 : run.prepared;
			const ready = quietReply(event.text) === null ? readable(event.text, false) : [];
			if (!readingFor(state, run.turn) || ready.length <= prepared) {
				return keep({ reply: event.text, sessionId, prepared });
			}
			const lang = languageOf(event.text, languageOf(run.turn.request ?? run.turn.heard));
			const text = ready.slice(prepared).join(' ');
			return keep({ reply: event.text, sessionId, prepared: ready.length }, [
				{ type: 'prepare', text, lang }
			]);
		}
	}
	return null;
}

function commit(state: State, draft: Draft, run: Early, ctx: Ctx): Step {
	const { turn } = run;
	let next: State = {
		...state,
		phase: {
			kind: 'thinking',
			turn,
			question: null,
			reading: readingFor(state, turn),
			sessionId: run.sessionId,
			readOutside: run.readOutside
		},
		lastTurn: turn
	};
	const effects: Effect[] = [
		{ type: 'clearTimer', timer: 'capture' },
		...release(draft.utterances.map((u) => u.id))
	];
	const replay = (event: Event) => {
		const result = step(next, event, ctx);
		next = result.state;
		effects.push(...result.effects);
	};
	if (run.reply) {
		replay({ type: 'replyDelta', turnId: turn.id, text: run.reply, sessionId: run.sessionId });
	}
	for (const event of run.held) replay(event);
	return { state: next, effects };
}

function newTurn(state: State, draft: Draft, id: string): Turn {
	return {
		id,
		conversationId: draft.conversationId,
		route: draft.route,
		provider: state.settings.provider,
		heard: draft.utterances
			.map((u) => u.text.trim())
			.filter(Boolean)
			.join(' '),
		request: null,
		reply: '',
		status: 'transcribing',
		error: null,
		startedAt: draft.startedAt,
		endedAt: null,
		typed: false
	};
}

function dispatch(state: State, draft: Draft, ctx: Ctx): Step {
	const turn = newTurn(state, draft, draft.early ? ctx.newId() : draft.id);
	const resume = draft.early?.sessionId ?? resumeFor(state, turn);
	const ids = draft.utterances.map((u) => u.id);
	return {
		state: {
			...state,
			phase: {
				kind: 'thinking',
				turn,
				question: null,
				reading: readingFor(state, turn),
				sessionId: null,
				readOutside: continued(state, turn)?.readOutside ?? false
			},
			lastTurn: turn
		},
		effects: [
			...dropEarly(draft, 'The user said more.'),
			{ type: 'clearTimer', timer: 'capture' },
			{ type: 'run', turn, utteranceIds: ids, resume },
			...release(ids)
		]
	};
}

function continued(state: State, turn: Turn): Conversation | null {
	const conversation = state.conversations[turn.route];
	return conversation?.id === turn.conversationId ? conversation : null;
}

function resumeFor(state: State, turn: Turn): string | null {
	return continued(state, turn)?.sessionId ?? null;
}

function typed(state: State, event: Extract<Event, { type: 'typed' }>, ctx: Ctx): Step {
	const { phase } = state;
	const { route } = event;
	const request = event.text.trim();
	if (!request || phase.kind === 'thinking') return same(state);
	const effects: Effect[] = [];
	let conversationId: string | null = null;
	if (phase.kind === 'capturing') {
		effects.push(...dropEarly(phase.draft, 'The user typed a request.'));
		effects.push({ type: 'clearTimer', timer: 'capture' });
		effects.push(...release(phase.draft.utterances.map((u) => u.id)));
	} else if (phase.kind === 'followup') {
		effects.push({ type: 'clearTimer', timer: 'followup' });
		if (phase.route === route) conversationId = phase.conversationId;
	} else if (phase.kind === 'talking') {
		effects.push({ type: 'hush', id: phase.id });
		if (phase.conversation?.route === route) conversationId = phase.conversation.id;
	}
	const conversation = event.aloud ? null : conversationFor(state, route, ctx, conversationId);
	const turn: Turn = {
		id: ctx.newId(),
		conversationId: conversation?.id ?? ctx.newId(),
		route,
		provider: state.settings.provider,
		heard: request,
		request,
		reply: '',
		status: 'thinking',
		error: null,
		startedAt: ctx.now,
		endedAt: null,
		typed: !event.aloud
	};
	effects.push({ type: 'run', turn, utteranceIds: [], resume: resumeFor(state, turn) });
	return {
		state: {
			...state,
			phase: {
				kind: 'thinking',
				turn,
				question: null,
				reading: readingFor(state, turn),
				sessionId: null,
				readOutside: continued(state, turn)?.readOutside ?? false
			},
			lastTurn: turn
		},
		effects
	};
}

function timeout(state: State, timer: TimerName, ctx: Ctx): Step {
	const { phase } = state;
	if (timer === 'capture' && phase.kind === 'capturing') {
		const { draft } = phase;
		if (draft.early) return commit(state, draft, draft.early, ctx);
		if (draft.hasContent) return dispatch(state, draft, ctx);
		// Only an opener was heard and nothing followed.
		return {
			state: { ...state, phase: { kind: 'listening' } },
			effects: [
				{ type: 'sound', sound: 'cancel' },
				...release(phase.draft.utterances.map((u) => u.id))
			]
		};
	}
	if (timer === 'followup' && phase.kind === 'followup') {
		return same({ ...state, phase: { kind: 'listening' } });
	}
	if (timer === 'question') return answer(state, false, 'The user did not answer in time.');
	if (timer === 'resume') {
		const over = overable(state);
		if (over?.paused)
			return {
				state: setOver(state, { paused: false }),
				effects: [{ type: 'resume', id: over.id }]
			};
	}
	return same(state);
}

function updateTurn(state: State, turnId: string, change: (t: Turn) => Turn): Step {
	const { phase } = state;
	if (phase.kind !== 'thinking' || phase.turn.id !== turnId) return same(state);
	const turn = change(phase.turn);
	return same({ ...state, phase: { ...phase, turn }, lastTurn: turn });
}

function ask(state: State, event: Extract<Event, { type: 'ask' }>, ctx: Ctx): Step {
	const { phase } = state;
	const refuse = (reason: string): Step => ({
		state,
		effects: [{ type: 'answered', id: event.id, allow: false, reason }]
	});
	if (phase.kind !== 'thinking') return refuse('Sail is not working on a request.');
	if (event.tool && runsUnasked(event.tool) && !phase.readOutside) {
		return { state, effects: [{ type: 'answered', id: event.id, allow: true, reason: '' }] };
	}
	if (phase.question) {
		return refuse('Another question is waiting for the user. Ask again once it is answered.');
	}
	const question: Question = {
		id: event.id,
		title: event.title,
		detail: event.detail,
		askedAt: ctx.now
	};
	// Sail stops talking to ask, so it hears the answer.
	const talk = phase.reading?.talk;
	const reading = talk ? { ...phase.reading!, talk: null } : phase.reading;
	return {
		state: { ...state, phase: { ...phase, question, reading } },
		effects: [
			...(talk ? [{ type: 'hush', id: talk } as const] : []),
			{ type: 'asked', question },
			{ type: 'sound', sound: 'wake' },
			{ type: 'timer', timer: 'question', at: ctx.now + QUESTION_MS }
		]
	};
}

function answer(state: State, allow: boolean, reason: string): Step {
	const { phase } = state;
	if (phase.kind !== 'thinking' || !phase.question) return same(state);
	return {
		state: { ...state, phase: { ...phase, question: null } },
		effects: dropQuestion(phase, allow, reason)
	};
}

function dropQuestion(phase: Phase, allow: boolean, reason: string): Effect[] {
	if (phase.kind !== 'thinking' || !phase.question) return [];
	return [
		{ type: 'clearTimer', timer: 'question' },
		{ type: 'answered', id: phase.question.id, allow, reason }
	];
}

function finish(turn: Turn, status: TurnStatus, ctx: Ctx, patch: Partial<Turn>) {
	return { ...turn, ...patch, status, endedAt: ctx.now };
}

function replyDone(
	state: State,
	turnId: string,
	text: string,
	sessionId: string | null,
	ctx: Ctx
): Step {
	const { phase } = state;
	if (phase.kind !== 'thinking' || phase.turn.id !== turnId) return same(state);
	const quiet = quietReply(text);
	const turn = finish(phase.turn, 'done', ctx, { reply: quiet ?? text });
	const conversations = remember(state, turn, sessionId ?? phase.sessionId, ctx);
	const effects: Effect[] = [
		...dropQuestion(phase, false, 'The request ended.'),
		{ type: 'finished', turn }
	];
	const next = { ...state, conversations, lastTurn: turn };
	const talked = { id: turn.conversationId, route: turn.route };
	const { reading } = phase;
	if (reading?.hushed) return { state: { ...next, phase: { kind: 'listening' } }, effects };
	if (quiet !== null) {
		if (reading?.talk) effects.push(...readOn(state, phase, phase.turn.reply, true, ctx).effects);
	} else if (reading) {
		const read = readOn(state, phase, text, true, ctx);
		const talk = read.reading?.talk;
		if (talk) {
			return {
				state: {
					...next,
					phase: {
						kind: 'talking',
						id: talk,
						conversation: talked,
						said: read.reading!.said.join(' '),
						paused: read.reading!.paused,
						misses: read.reading!.misses
					}
				},
				effects: [...effects, ...read.effects]
			};
		}
		effects.push(...read.effects);
	} else {
		const words = state.settings.speak && !turn.typed && !state.muted ? spokenAnswer(turn) : '';
		if (words) {
			const id = ctx.newId();
			const lang = languageOf(words, languageOf(turn.request ?? turn.heard));
			return {
				state: {
					...next,
					phase: {
						kind: 'talking',
						id,
						conversation: talked,
						said: words,
						paused: false,
						misses: 0
					}
				},
				effects: [...effects, { type: 'speak', id, text: words, more: false, lang }]
			};
		}
	}
	const opened = openFollowUp(next, talked, ctx);
	return {
		state: opened.state,
		effects: [...effects, { type: 'sound', sound: 'done' }, ...opened.effects]
	};
}

/** The conversation goes on from this turn: the next request resumes its session. */
function remember(state: State, turn: Turn, sessionId: string | null, ctx: Ctx) {
	const previous = state.conversations[turn.route];
	const continuing = previous?.id === turn.conversationId ? previous : null;
	const conversation: Conversation = {
		id: turn.conversationId,
		route: turn.route,
		provider: turn.provider,
		sessionId: sessionId ?? continuing?.sessionId ?? null,
		lastAt: ctx.now,
		turns: (continuing?.turns ?? 0) + 1,
		readOutside:
			(state.phase.kind === 'thinking' && state.phase.readOutside) ||
			(continuing?.readOutside ?? false)
	};
	return { ...state.conversations, [turn.route]: conversation };
}

function openFollowUp(state: State, conversation: { id: string; route: RouteId }, ctx: Ctx): Step {
	const { followUpMs } = state.settings;
	if (followUpMs <= 0 || state.muted) return same({ ...state, phase: { kind: 'listening' } });
	const until = ctx.now + followUpMs;
	return {
		state: {
			...state,
			phase: { kind: 'followup', conversationId: conversation.id, route: conversation.route, until }
		},
		effects: [{ type: 'timer', timer: 'followup', at: until }]
	};
}

function afterTalk(state: State, ctx: Ctx): Step {
	const { phase } = state;
	if (phase.kind !== 'talking' || !phase.conversation) {
		return same({ ...state, phase: { kind: 'listening' } });
	}
	return openFollowUp(state, phase.conversation, ctx);
}

function preview(state: State, text: string, ctx: Ctx): Step {
	const { phase } = state;
	if (!text.trim() || phase.kind === 'capturing' || phase.kind === 'thinking') return same(state);
	const effects: Effect[] = [];
	if (phase.kind === 'followup') effects.push({ type: 'clearTimer', timer: 'followup' });
	if (phase.kind === 'talking') effects.push({ type: 'hush', id: phase.id });
	const id = ctx.newId();
	effects.push({ type: 'speak', id, text, more: false, lang: languageOf(text) });
	return {
		state: {
			...state,
			phase: { kind: 'talking', id, conversation: null, said: text, paused: false, misses: 0 }
		},
		effects
	};
}

function replyFailed(state: State, turnId: string, error: TurnError, ctx: Ctx): Step {
	const { phase } = state;
	if (phase.kind !== 'thinking' || phase.turn.id !== turnId) return same(state);
	const turn = finish(phase.turn, 'failed', ctx, { error });
	const conversations = { ...state.conversations };
	// A session the provider no longer knows must not be resumed again.
	if (error.code === 'session_lost' && conversations[turn.route]?.id === turn.conversationId) {
		delete conversations[turn.route];
	}
	return {
		state: { ...state, conversations, lastTurn: turn, phase: { kind: 'listening' } },
		effects: [
			...hushTalk(phase),
			...dropQuestion(phase, false, 'The request ended.'),
			{ type: 'finished', turn },
			{ type: 'sound', sound: 'error' }
		]
	};
}

function cancel(state: State, ctx: Ctx, alsoRelease: number[] = []): Step {
	const { phase } = state;
	if (phase.kind === 'capturing') {
		return {
			state: { ...state, phase: { kind: 'listening' } },
			effects: [
				...dropEarly(phase.draft, 'The user cancelled the request.'),
				{ type: 'clearTimer', timer: 'capture' },
				{ type: 'sound', sound: 'cancel' },
				...release([...phase.draft.utterances.map((u) => u.id), ...alsoRelease])
			]
		};
	}
	if (phase.kind === 'thinking') {
		// While Sail reads the answer, cancel stops the voice, like Stop in the app.
		if (phase.reading?.talk) return hushReading(state, phase, alsoRelease);
		const turn = finish(phase.turn, 'cancelled', ctx, {});
		return {
			state: { ...state, lastTurn: turn, phase: { kind: 'listening' } },
			effects: [
				...dropQuestion(phase, false, 'The user cancelled the request.'),
				{ type: 'abort', turnId: turn.id },
				{ type: 'finished', turn },
				{ type: 'sound', sound: 'cancel' },
				...release(alsoRelease)
			]
		};
	}
	if (phase.kind === 'followup') {
		return {
			state: { ...state, phase: { kind: 'listening' } },
			effects: [{ type: 'clearTimer', timer: 'followup' }, ...release(alsoRelease)]
		};
	}
	if (phase.kind === 'talking') {
		return {
			state: { ...state, phase: { kind: 'listening' } },
			effects: [{ type: 'hush', id: phase.id }, ...release(alsoRelease)]
		};
	}
	return { state, effects: release(alsoRelease) };
}

type Thinking = Extract<Phase, { kind: 'thinking' }>;

/** A spoken question has its answer read aloud as it streams in. */
function readingFor(state: State, turn: Turn): Reading | null {
	return state.settings.speak && !turn.typed && !state.muted && turn.route === 'ask'
		? { said: [], talk: null, hushed: false, paused: false, misses: 0 }
		: null;
}

function replyDelta(
	state: State,
	turnId: string,
	text: string,
	sessionId: string | null,
	ctx: Ctx
): Step {
	const { phase } = state;
	if (phase.kind !== 'thinking' || phase.turn.id !== turnId) return same(state);
	const quiet = quietReply(text);
	const turn = { ...phase.turn, reply: quiet ?? text };
	// A message before the quiet one may be read still: it ends with its own sentences.
	const read =
		quiet === null
			? readOn(state, phase, text, false, ctx)
			: {
					reading: null,
					effects: phase.reading?.talk
						? readOn(state, phase, phase.turn.reply, true, ctx).effects
						: []
				};
	const session = sessionId ?? phase.sessionId;
	return {
		state: {
			...state,
			phase: { ...phase, turn, reading: read.reading, sessionId: session },
			lastTurn: turn
		},
		effects: read.effects
	};
}

const startsWith = (all: string[], start: string[]) => start.every((s, i) => all[i] === s);

/**
 * Hands the voice the sentences of the reply that are ready. A reply that does not go on from
 * the text before it is the provider's next message, after a tool call, so the end of the one
 * before is ready too.
 */
function readOn(
	state: State,
	phase: Thinking,
	reply: string,
	done: boolean,
	ctx: Ctx
): { reading: Reading | null; effects: Effect[] } {
	const { reading } = phase;
	if (!reading || reading.hushed) return { reading, effects: [] };
	if (state.muted || !state.settings.speak) return { reading: null, effects: hushTalk(phase) };
	const before = phase.turn.reply;
	const now = readable(reply, done);
	const nextMessage = !done
		? !reply.startsWith(before)
		: reading.said.length
			? !startsWith(now, reading.said)
			: !reply.trim().startsWith(before.trim());
	const tail = nextMessage ? readable(before, true).slice(reading.said.length) : [];
	const said = nextMessage ? [] : reading.said;
	const words = [...tail, ...now.slice(said.length)];
	const kept = now.length >= said.length ? now : said;
	if (!words.length && !(done && reading.talk))
		return { reading: { ...reading, said: kept }, effects: [] };
	const talk = reading.talk ?? ctx.newId();
	const lang = languageOf(reply, languageOf(phase.turn.request ?? phase.turn.heard));
	return {
		reading: { ...reading, said: kept, talk },
		effects: [{ type: 'speak', id: talk, text: words.join(' '), more: !done, lang }]
	};
}

function hushTalk(phase: Phase): Effect[] {
	return phase.kind === 'thinking' && phase.reading?.talk
		? [{ type: 'hush', id: phase.reading.talk }]
		: [];
}

/** The user stopped the voice while the answer streams in: the turn goes on without it. */
function hushReading(state: State, phase: Thinking, released: number[]): Step {
	return {
		state: {
			...state,
			phase: { ...phase, reading: { ...phase.reading!, talk: null, hushed: true, paused: false } }
		},
		effects: [...hushTalk(phase), ...release(released)]
	};
}

function spoken(state: State, id: string, ctx: Ctx): Step {
	const { phase } = state;
	if (phase.kind === 'talking' && phase.id === id) return afterTalk(state, ctx);
	if (phase.kind === 'thinking' && phase.reading?.talk === id) {
		return same({
			...state,
			phase: { ...phase, reading: { ...phase.reading, talk: null, paused: false } }
		});
	}
	return same(state);
}

interface Over {
	id: string;
	paused: boolean;
	misses: number;
	said: string;
}

function overable(state: State): Over | null {
	const { phase } = state;
	if (!state.settings.talkOver || state.muted) return null;
	if (phase.kind === 'talking') return phase;
	if (phase.kind === 'thinking' && phase.reading?.talk && !phase.question) {
		const { talk, paused, misses, said } = phase.reading;
		return { id: talk, paused, misses, said: said.join(' ') };
	}
	return null;
}

function setOver(state: State, change: Partial<Pick<Over, 'paused' | 'misses'>>): State {
	const { phase } = state;
	if (phase.kind === 'talking') return { ...state, phase: { ...phase, ...change } };
	if (phase.kind === 'thinking' && phase.reading) {
		return { ...state, phase: { ...phase, reading: { ...phase.reading, ...change } } };
	}
	return state;
}

/** With follow-ups off, talking over Sail takes the name. */
function talkedOver(state: State, u: Utterance, verdict: GateVerdict | null, ctx: Ctx): Step {
	const over = overable(state)!;
	const { wake, followUpMs } = state.settings;
	const text = u.text.trim();
	const named = verdict !== null && verdict.route !== 'none';
	const backchannel = isBackchannel(text, wake);
	// One word without the name is most often noise the speech model made a word of.
	const miss =
		!text || isEcho(text, over.said) || (!named && !backchannel && words(text).length < 2);
	const ignore = miss || backchannel || (!named && followUpMs <= 0);
	const unpause: Effect[] = over.paused
		? [
				{ type: 'clearTimer', timer: 'resume' },
				{ type: 'resume', id: over.id }
			]
		: [];
	if (ignore) {
		const misses = over.misses + (miss && over.paused ? 1 : 0);
		return {
			state: setOver(state, { paused: false, misses }),
			effects: [...unpause, ...release([u.id])]
		};
	}

	const { phase } = state;
	const stopped: Effect[] = [
		{ type: 'clearTimer', timer: 'resume' },
		{ type: 'hush', id: over.id, over: true }
	];
	let next = state;
	let from: { id: string; route: RouteId } | null = null;
	if (phase.kind === 'talking') {
		from = phase.conversation;
	} else if (phase.kind === 'thinking') {
		// The answer is cut short: the turn ends with what came, and its session goes on.
		const turn = finish(phase.turn, 'cancelled', ctx, {});
		next = {
			...state,
			conversations: remember(state, turn, phase.sessionId, ctx),
			lastTurn: turn
		};
		from = { id: turn.conversationId, route: turn.route };
		stopped.push({ type: 'abort', turnId: turn.id }, { type: 'finished', turn });
	}
	const route = named ? (verdict.route as RouteId) : (from?.route ?? 'ask');
	const started = startCapture(
		next,
		route,
		u,
		named ? verdict.complete : true,
		from?.route === route ? from.id : null,
		ctx
	);
	return { state: started.state, effects: [...stopped, ...started.effects] };
}
