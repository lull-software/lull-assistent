import type { ProviderId, TurnError } from '../../core/types.ts';
import { childEnv, jsonLines, onPath, spawnTracked, type Exit } from '../proc.ts';

// Each provider is the official CLI the user is already signed in to. Codex and Antigravity start
// once per turn, Claude stays up for a conversation. Sail never sees a password, token or API
// key. A follow-up resumes the CLI's own session, so the provider keeps the context (T3 Code
// works the same way).

export interface ProviderRequest {
	/** What the user asked, as text. */
	prompt: string;
	/** How to answer: plain spoken-style text, or a Markdown note. */
	instructions: string;
	/** The provider's session to continue, or null for a new one. */
	resume: string | null;
	/** An empty folder the CLI runs in. */
	cwd: string;
	/** Told the name of each tool the provider starts to use. */
	onTool?: (name: string) => void;
}

export interface ProviderReply {
	text: string;
	sessionId: string | null;
}

export interface ProviderRun {
	/** Resolves with the answer, or rejects with a ProviderError. */
	done: Promise<ProviderReply>;
	/** Resolves once the CLI can take the next turn: it exited, or its stream for this one ended. */
	exited: Promise<void>;
	/** Stops the CLI and everything it started. */
	abort(): void;
}

export interface Provider {
	id: ProviderId;
	label: string;
	command: string;
	/** onText gets the whole reply so far, each time it grows, and the session once it is known. */
	run(request: ProviderRequest, onText: OnText): ProviderRun;
	/** Starts what a new question with these instructions needs, so it does not wait for it. */
	ready?(instructions: string, cwd: string): void;
	/** Ends what it keeps running. An answer in progress still comes in. */
	close?(): void;
}

export type OnText = (text: string, sessionId: string | null) => void;

export type ProviderErrorCode =
	'not_installed' | 'not_signed_in' | 'limit' | 'session_lost' | 'aborted' | 'timeout' | 'failed';

export class ProviderError extends Error {
	readonly code: ProviderErrorCode;
	constructor(code: ProviderErrorCode, message: string) {
		super(message);
		this.code = code;
	}
	toTurnError(): TurnError {
		return { code: this.code, message: this.message };
	}
}

/** A turn that takes longer than this is stopped. Web searches can take a while. */
export const TURN_TIMEOUT_MS = 5 * 60_000;
const EXIT_GRACE_MS = 10_000;

const LIMIT =
	/usage limit|rate limit|quota|resource_exhausted|too many requests|\b429\b|limit reached|out of credits/i;
const SIGNED_OUT =
	/not (logged|signed) in|please (log|sign) in|\/login|authenticat|unauthori[sz]ed|\b401\b|invalid api key|credentials/i;

/** Sorts an error message from a CLI into something the user can act on. */
export function classify(message: string, lost: RegExp): ProviderErrorCode {
	if (lost.test(message)) return 'session_lost';
	if (LIMIT.test(message)) return 'limit';
	if (SIGNED_OUT.test(message)) return 'not_signed_in';
	return 'failed';
}

/** The last meaningful line of stderr, without the version manager's noise. */
export function lastError(stderr: string): string {
	const lines = stderr
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l && !/^mise\b/.test(l) && !/^warning:/i.test(l));
	const error = lines.findLast((l) => /error/i.test(l));
	return (error ?? lines.at(-1) ?? '').replace(/^error:\s*/i, '').slice(0, 500);
}

export interface StreamParser {
	/** Reads one JSON event from the CLI's stdout. */
	event(o: Record<string, unknown>): void;
	/** The reply so far, for the live view. */
	text(): string;
	sessionId(): string | null;
	/** The answer as soon as the CLI reported it, before the CLI exits. */
	answer(): ProviderReply | null;
	/** The answer once the CLI exited, or the error it reported. */
	finish(exit: Exit): ProviderReply | ProviderError;
}

export function notInstalled(provider: { label: string; command: string }): ProviderRun {
	const error = new ProviderError(
		'not_installed',
		`${provider.label} is not installed: "${provider.command}" is not on PATH.`
	);
	return { done: Promise.reject(error), exited: Promise.resolve(), abort() {} };
}

/** Starts a CLI, feeds its JSON lines to a parser and settles the turn when it exits. */
export function runCli(
	provider: { label: string; command: string },
	args: string[],
	stdin: string | null,
	cwd: string,
	parser: StreamParser,
	onText: OnText
): ProviderRun {
	const binary = onPath(provider.command);
	if (!binary) return notInstalled(provider);
	const proc = spawnTracked(binary, args, {
		cwd,
		env: childEnv(),
		stdio: [stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe']
	});
	if (stdin !== null) {
		proc.child.stdin?.on('error', () => {});
		proc.child.stdin?.end(stdin);
	}
	let stopped: ProviderError | null = null;
	let timer = setTimeout(() => {
		stopped = new ProviderError('timeout', `${provider.label} took longer than 5 minutes.`);
		proc.kill();
	}, TURN_TIMEOUT_MS);
	let answered: ((reply: ProviderReply) => void) | null = null;
	const answer = new Promise<ProviderReply>((resolve) => (answered = resolve));
	let shown = '';
	jsonLines(proc.child, (o) => {
		parser.event(o);
		const text = parser.text();
		if (text !== shown) {
			shown = text;
			onText(text, parser.sessionId());
		}
		const reply = answered ? parser.answer() : null;
		if (reply) {
			// The CLI tidies up after it answered: the turn does not wait for that.
			answered!(reply);
			answered = null;
			clearTimeout(timer);
			timer = setTimeout(proc.kill, EXIT_GRACE_MS);
		}
	});
	const exited = proc.exited.then((exit) => {
		clearTimeout(timer);
		return exit;
	});
	const done = Promise.race([
		answer,
		exited.then((exit) => {
			if (stopped) throw stopped;
			const result = parser.finish(exit);
			if (result instanceof ProviderError) throw result;
			return result;
		})
	]);
	return {
		done,
		exited: exited.then(() => {}),
		abort() {
			stopped ??= new ProviderError('aborted', 'Cancelled.');
			proc.kill();
		}
	};
}

export function str(v: unknown): string | null {
	return typeof v === 'string' ? v : null;
}

export function obj(v: unknown): Record<string, unknown> | null {
	return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
