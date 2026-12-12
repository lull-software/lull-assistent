export const ROUTES = ['ask', 'idea'] as const;
export type RouteId = (typeof ROUTES)[number];

export const PROVIDERS = ['claude', 'codex', 'antigravity'] as const;
export type ProviderId = (typeof PROVIDERS)[number];

/** One stretch of speech the voice activity detector cut out and the listening model transcribed. */
export interface Utterance {
	id: number;
	text: string;
	/** Wall-clock time the speech ended, in ms. */
	at: number;
}

/** Which tier of the gate decided: the wake word, a fixed opener phrase, the local model, or nothing matched. */
export type GateSource = 'wake' | 'phrase' | 'model' | 'none';

export interface GateVerdict {
	route: RouteId | 'none';
	/** True when the utterance already holds the request, false when it only opens one ("hey Lull"). */
	complete: boolean;
	by: GateSource;
}

export interface TurnError {
	code: string;
	message: string;
}

export type TurnStatus = 'transcribing' | 'thinking' | 'done' | 'failed' | 'cancelled';

export interface Turn {
	id: string;
	conversationId: string;
	route: RouteId;
	provider: ProviderId;
	/** What the listening model heard, joined. */
	heard: string;
	/** The text sent to the provider, after the accurate transcription. Null until known. */
	request: string | null;
	/** The reply so far. */
	reply: string;
	status: TurnStatus;
	error: TurnError | null;
	startedAt: number;
	endedAt: number | null;
	/** True when typed in the app or the CLI instead of spoken. */
	typed: boolean;
}

/** A tool call that changes something, waiting for the user's yes. The turn waits with it. */
export interface Question {
	id: string;
	/** What would happen, in one line. */
	title: string;
	/** What the user should read before saying yes, such as the message for an agent. */
	detail: string;
	askedAt: number;
}

/** A finished turn as the history keeps it. */
export interface TurnRecord extends Turn {
	/** The idea note this turn wrote, if any. */
	note: string | null;
}
