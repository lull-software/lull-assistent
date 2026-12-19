import type { Config } from './config.ts';
import type { ProviderId, Question, RouteId, Turn, TurnRecord } from './types.ts';

// The daemon's API: JSON objects, one per line, over a Unix socket only the user can open
// ($XDG_RUNTIME_DIR/lull-sail/daemon.sock). The app, the bar widget and the CLI all
// use it. See docs/protocol.md.

export const PROTOCOL_VERSION = 1;

/** Something the user may need to fix: a missing model, a microphone that failed, ... */
export interface Problem {
	code: string;
	message: string;
}

export type PhaseName = 'listening' | 'capturing' | 'thinking' | 'followup' | 'talking';

export interface Stats {
	startedAt: number;
	/** Audio received, in seconds. */
	audioSeconds: number;
	/** Audio the loudness gate passed on to voice detection. The rest cost almost nothing. */
	vadSeconds: number;
	/** Stretches of speech transcribed. */
	utterances: number;
	speechSeconds: number;
	/** Utterances the gate sent on: the wake word, an idea phrase or the local model said yes. */
	gated: number;
	/** Utterances that needed the local model. */
	modelCalls: number;
	/** Requests sent to a provider. */
	turns: number;
	/** The daemon's own CPU time since it started, and its share of one core over the last minute. */
	cpuSeconds: number;
	cpuPercent: number;
	rssMb: number;
}

export interface Status {
	version: string;
	protocol: number;
	pid: number;
	name: string;
	muted: boolean;
	/** Someone is talking right now (voice detected). Never says what. */
	speaking: boolean;
	phase: PhaseName;
	route: RouteId | null;
	provider: ProviderId;
	/** The request being captured, as heard so far. */
	draft: { route: RouteId; text: string } | null;
	/** The turn in progress, or else the last one. */
	turn: Turn | null;
	question: Question | null;
	problems: Problem[];
	/** voice: the model and voice that read answers aloud, or null when answers are not read. */
	engines: { listen: string; request: string | null; gate: string | null; voice: string | null };
	/** A model the daemon is downloading, in bytes: a listening model or the voice. */
	download: { model: string; done: number; total: number } | null;
	stats: Stats;
}

/** An output device: a PipeWire sink. */
export interface Speaker {
	/** The node name, as `speakers` in the config holds it. */
	name: string;
	/** The name people know it by, such as "Scarlett 4i4 4th Gen Analog Surround 2.1". */
	description: string;
	/** It is the system's default output right now. */
	default: boolean;
	/** False for a picked device that is not there now, such as a speaker that is switched off. */
	connected: boolean;
}

/** A T3 Code thread, as `t3 thread list` describes it. */
export interface T3Thread {
	id: string;
	title: string;
	/** The title of its project in T3 Code. */
	project: string;
	/** As T3 Code says it, such as `running`, `idle`, `completed`, `failed` or `interrupted`. */
	status: string;
	/** The agent asked the user something and waits for the answer. */
	waitingForInput: boolean;
	/** The user marked it done. */
	settled: boolean;
	snoozed: boolean;
	/** In ms since 1970. */
	updatedAt: number;
	/** Opens the thread in T3 Code. Always https. */
	link: string | null;
}

export interface Methods {
	status: { params: void; result: Status };
	/** Answers with the status, then sends events on the same connection. */
	subscribe: { params: void; result: Status };
	mute: { params: void; result: Status };
	unmute: { params: void; result: Status };
	toggle: { params: void; result: Status };
	cancel: { params: void; result: Status };
	/**
	 * A typed request. With `aloud`, it starts a conversation as if it was spoken: Sail reads the
	 * answer aloud and listens for a follow-up.
	 */
	say: { params: { text: string; route?: RouteId; aloud?: boolean }; result: { turnId: string } };
	/** Says the welcome now, as Sail does once after the computer starts. */
	welcome: { params: void; result: { turnId: string } };
	history: { params: { limit?: number } | void; result: TurnRecord[] };
	clearHistory: { params: void; result: null };
	config: { params: void; result: ConfigInfo };
	/** Merges settings into the config file and applies them. */
	configure: { params: { patch: Record<string, unknown> }; result: ConfigInfo };
	/** Reads the config file again. */
	reload: { params: void; result: ConfigInfo };
	/** Asks the user before a tool changes something. Answers once the user did, or after a minute. */
	ask: {
		params: { title: string; detail: string; tool?: string };
		result: { allow: boolean; reason: string };
	};
	answer: { params: { allow: boolean }; result: Status };
	/** Says a sample sentence in the configured voice. `cancel` stops it. */
	previewVoice: { params: void; result: Status };
	/** The output devices connected now and the picked ones that are not, by description. */
	speakers: { params: void; result: Speaker[] };
	/** The T3 Code threads that changed in the last week, newest first. Needs `tools.t3`. */
	threads: { params: void; result: T3Thread[] };
}

export type Method = keyof Methods;

export interface ConfigInfo {
	path: string;
	config: Config;
	problems: string[];
}

export interface Request {
	id: number | string;
	method: Method;
	params?: unknown;
}

export type Response =
	{ id: number | string; result: unknown } | { id: number | string | null; error: Problem };

export type ServerEvent =
	| { event: 'status'; data: Status }
	/** A turn finished: answered, failed or cancelled. */
	| { event: 'turn'; data: TurnRecord };

/** The longest line either side may send. */
export const MAX_LINE = 256 * 1024;
