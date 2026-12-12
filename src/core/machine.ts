import { isCancel, isCloser, isHush, isNo, isYes, endsWithSendPhrase } from './phrases.ts';
import { spokenAnswer } from './spoken.ts';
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
	provider: ProviderId;
	/** Read the answer to a spoken request aloud. */
	speak: boolean;
	/** Silence after the last speech before a captured request is sent. */
	endSilenceMs: number;
	/** How long to wait for the request after an opener such as "hey Lull". */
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
/** How long a question waits for the user's answer before it counts as no. */
export const QUESTION_MS = 60_000;

export interface Conversation {
	id: string;
	route: RouteId;
	provider: ProviderId;
	sessionId: string | null;
	lastAt: number;
	turns: number;
}

export interface Draft {
	id: string;
	conversationId: string;
	route: RouteId;
	utterances: Utterance[];
	/** False while only an opener ("I got an idea") was heard. */
	hasContent: boolean;
	startedAt: number;
}

export type Phase =
	| { kind: 'listening' }
	| { kind: 'capturing'; draft: Draft }
	| { kind: 'thinking'; turn: Turn; question: Question | null }
	| { kind: 'followup'; conversationId: string; route: RouteId; until: number }
	/** Lull reads something aloud. After an answer, the follow-up window opens once it is done. */
	| { kind: 'talking'; id: string; conversation: { id: string; route: RouteId } | null };

export interface State {
	muted: boolean;
	phase: Phase;
	/** The latest conversation per route; resumed while fresh. */
	conversations: Partial<Record<RouteId, Conversation>>;
	lastTurn: Turn | null;
	settings: MachineSettings;
}

export type TimerName = 'capture' | 'followup' | 'question';
export type Sound = 'wake' | 'done' | 'error' | 'cancel';

export type Event =
	| { type: 'mute' }
	| { type: 'unmute' }
	| { type: 'toggle' }
	| { type: 'settings'; settings: MachineSettings }
	| { type: 'speechStart' }
	| { type: 'heard'; utterance: Utterance; verdict: GateVerdict | null }
	| { type: 'typed'; text: string; route: RouteId }
	| { type: 'timeout'; timer: TimerName }
	| { type: 'transcribed'; turnId: string; text: string }
	| { type: 'replyDelta'; turnId: string; text: string }
	| { type: 'replyDone'; turnId: string; text: string; sessionId: string | null }
	| { type: 'replyFailed'; turnId: string; error: TurnError }
	| { type: 'ask'; id: string; title: string; detail: string }
	| { type: 'answer'; allow: boolean }
	| { type: 'cancel' }
	/** Lull finished saying something, or could not say it. */
	| { type: 'spoken'; id: string }
	/** Say a sample in the configured voice. */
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
	/** Say this aloud, then send `spoken` with the same id. */
	| { type: 'speak'; id: string; text: string }
	| { type: 'hush'; id: string };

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
			return typed(state, event.text, event.route, ctx);
		case 'timeout':
			return timeout(state, event.timer, ctx);
		case 'transcribed':
			return updateTurn(state, event.turnId, (t) => ({
				...t,
				request: event.text,
				status: 'thinking'
			}));
		case 'replyDelta':
			return updateTurn(state, event.turnId, (t) => ({ ...t, reply: event.text }));
		case 'replyDone':
			return replyDone(state, event.turnId, event.text, event.sessionId, ctx);
		case 'replyFailed':
			return replyFailed(state, event.turnId, event.error, ctx);
		case 'ask':
			return ask(state, event, ctx);
		case 'answer':
			return answer(state, event.allow, event.allow ? '' : 'The user said no.');
		case 'cancel':
			return cancel(state, ctx);
		case 'spoken':
			return state.phase.kind === 'talking' && state.phase.id === event.id
				? afterTalk(state, ctx)
				: same(state);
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
		effects.push({ type: 'clearTimer', timer: 'capture' });
		effects.push(...release(phase.draft.utterances.map((u) => u.id)));
		next = { kind: 'listening' };
	} else if (phase.kind === 'followup') {
		effects.push({ type: 'clearTimer', timer: 'followup' });
		next = { kind: 'listening' };
	} else if (phase.kind === 'talking') {
		effects.push({ type: 'hush', id: phase.id });
		next = { kind: 'listening' };
	}
	// A turn that is thinking keeps running: muting closes the mic, it does not drop the answer.
	return { state: { ...state, muted: true, phase: next }, effects };
}

function speechStart(state: State, ctx: Ctx): Step {
	const { phase } = state;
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
	const text = u.text.trim();
	if (state.muted) return { state, effects: release([u.id]) };

	if (phase.kind === 'listening') {
		if (!verdict || verdict.route === 'none') return { state, effects: release([u.id]) };
		return startCapture(state, verdict.route, u, verdict.complete, null, ctx);
	}

	if (phase.kind === 'capturing') {
		const { draft } = phase;
		if (!text) return { state, effects: [captureTimer(state, draft, ctx), ...release([u.id])] };
		if (isCancel(text)) {
			return {
				state: { ...state, phase: { kind: 'listening' } },
				effects: [
					{ type: 'clearTimer', timer: 'capture' },
					{ type: 'sound', sound: 'cancel' },
					...release([...draft.utterances.map((x) => x.id), u.id])
				]
			};
		}
		const grown: Draft = { ...draft, utterances: [...draft.utterances, u], hasContent: true };
		if (endsWithSendPhrase(text)) return dispatch(state, grown, ctx);
		return {
			state: { ...state, phase: { kind: 'capturing', draft: grown } },
			effects: [captureTimer(state, grown, ctx)]
		};
	}

	if (phase.kind === 'talking') {
		// Lull hears itself while it talks. Only "stop" counts.
		if (!isHush(text)) return { state, effects: release([u.id]) };
		return {
			state: { ...state, phase: { kind: 'listening' } },
			effects: [{ type: 'hush', id: phase.id }, ...release([u.id])]
		};
	}

	if (phase.kind === 'thinking') {
		if (text && isCancel(text)) return cancel(state, ctx, [u.id]);
		if (phase.question && (isYes(text) || isNo(text))) {
			const allow = isYes(text);
			const answered = answer(state, allow, allow ? '' : 'The user said no.');
			return { state: answered.state, effects: [...answered.effects, ...release([u.id])] };
		}
		return { state, effects: release([u.id]) };
	}

	// Follow-up window: speech continues the conversation without the wake word, unless the gate
	// heard a trigger for the other route, or the user just says thanks.
	if (!text) return { state, effects: release([u.id]) };
	if (isCloser(text) || isCancel(text)) {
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
		startedAt: ctx.now
	};
	return {
		state: { ...state, phase: { kind: 'capturing', draft } },
		effects: [{ type: 'sound', sound: 'wake' }, captureTimer(state, draft, ctx)]
	};
}

function dispatch(state: State, draft: Draft, ctx: Ctx): Step {
	const heardText = draft.utterances
		.map((u) => u.text.trim())
		.filter(Boolean)
		.join(' ');
	const turn: Turn = {
		id: draft.id,
		conversationId: draft.conversationId,
		route: draft.route,
		provider: state.settings.provider,
		heard: heardText,
		request: null,
		reply: '',
		status: 'transcribing',
		error: null,
		startedAt: draft.startedAt,
		endedAt: null,
		typed: false
	};
	const resume = resumeFor(state, turn);
	return {
		state: { ...state, phase: { kind: 'thinking', turn, question: null }, lastTurn: turn },
		effects: [
			{ type: 'clearTimer', timer: 'capture' },
			{ type: 'run', turn, utteranceIds: draft.utterances.map((u) => u.id), resume }
		]
	};
}

function resumeFor(state: State, turn: Turn): string | null {
	const conversation = state.conversations[turn.route];
	return conversation && conversation.id === turn.conversationId ? conversation.sessionId : null;
}

function typed(state: State, text: string, route: RouteId, ctx: Ctx): Step {
	const { phase } = state;
	const request = text.trim();
	if (!request || phase.kind === 'thinking') return same(state);
	const effects: Effect[] = [];
	let conversationId: string | null = null;
	if (phase.kind === 'capturing') {
		effects.push({ type: 'clearTimer', timer: 'capture' });
		effects.push(...release(phase.draft.utterances.map((u) => u.id)));
	} else if (phase.kind === 'followup') {
		effects.push({ type: 'clearTimer', timer: 'followup' });
		if (phase.route === route) conversationId = phase.conversationId;
	} else if (phase.kind === 'talking') {
		effects.push({ type: 'hush', id: phase.id });
		if (phase.conversation?.route === route) conversationId = phase.conversation.id;
	}
	const conversation = conversationFor(state, route, ctx, conversationId);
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
		typed: true
	};
	effects.push({ type: 'run', turn, utteranceIds: [], resume: resumeFor(state, turn) });
	return {
		state: { ...state, phase: { kind: 'thinking', turn, question: null }, lastTurn: turn },
		effects
	};
}

function timeout(state: State, timer: TimerName, ctx: Ctx): Step {
	const { phase } = state;
	if (timer === 'capture' && phase.kind === 'capturing') {
		if (phase.draft.hasContent) return dispatch(state, phase.draft, ctx);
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
	if (phase.kind !== 'thinking') return refuse('Lull is not working on a request.');
	if (phase.question) {
		return refuse('Another question is waiting for the user. Ask again once it is answered.');
	}
	const question: Question = {
		id: event.id,
		title: event.title,
		detail: event.detail,
		askedAt: ctx.now
	};
	return {
		state: { ...state, phase: { ...phase, question } },
		effects: [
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
	const turn = finish(phase.turn, 'done', ctx, { reply: text });
	const previous = state.conversations[turn.route];
	const continuing = previous?.id === turn.conversationId ? previous : null;
	const conversation: Conversation = {
		id: turn.conversationId,
		route: turn.route,
		provider: turn.provider,
		sessionId: sessionId ?? continuing?.sessionId ?? null,
		lastAt: ctx.now,
		turns: (continuing?.turns ?? 0) + 1
	};
	const conversations = { ...state.conversations, [turn.route]: conversation };
	const effects: Effect[] = [
		...dropQuestion(phase, false, 'The request ended.'),
		{ type: 'finished', turn }
	];
	const next = { ...state, conversations, lastTurn: turn };
	const words = state.settings.speak && !turn.typed && !state.muted ? spokenAnswer(turn) : '';
	if (words) {
		return {
			state: {
				...next,
				phase: {
					kind: 'talking',
					id: turn.id,
					conversation: { id: turn.conversationId, route: turn.route }
				}
			},
			effects: [...effects, { type: 'speak', id: turn.id, text: words }]
		};
	}
	const opened = openFollowUp(next, { id: turn.conversationId, route: turn.route }, ctx);
	return {
		state: opened.state,
		effects: [...effects, { type: 'sound', sound: 'done' }, ...opened.effects]
	};
}

/** After an answer: speech continues the conversation for a while, unless that is off. */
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
	effects.push({ type: 'speak', id, text });
	return { state: { ...state, phase: { kind: 'talking', id, conversation: null } }, effects };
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
				{ type: 'clearTimer', timer: 'capture' },
				{ type: 'sound', sound: 'cancel' },
				...release([...phase.draft.utterances.map((u) => u.id), ...alsoRelease])
			]
		};
	}
	if (phase.kind === 'thinking') {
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
