import { firstTurnPrompt } from '../../core/prompts.ts';
import type { Exit } from '../proc.ts';
import {
	ProviderError,
	classify,
	lastError,
	obj,
	runCli,
	str,
	type Provider,
	type ProviderReply,
	type ProviderRequest,
	type StreamParser
} from './provider.ts';

export interface AntigravityOptions {
	command: string;
	model: string | null;
}

const LOST = /conversation "[^"]*" not found|conversation not found/i;

/**
 * Google's Antigravity CLI (`agy`), on the user's Google AI plan. The Gemini CLI no longer
 * serves individual accounts, so this is how a Gemini subscription is used.
 * Tool permissions are never granted (print mode has nobody to ask) and the terminal is
 * sandboxed. The prompt is attached to -p, because a bare -p takes the next flag as its prompt.
 */
export function antigravityArgs(options: AntigravityOptions, request: ProviderRequest): string[] {
	const prompt = request.resume
		? request.prompt
		: firstTurnPrompt(request.instructions, request.prompt);
	const args = ['--output-format', 'stream-json', '--sandbox', '--disable-slash-commands'];
	if (options.model) args.push('--model', options.model);
	if (request.resume) args.push('--conversation', request.resume);
	args.push(`--print=${prompt}`);
	return args;
}

export function antigravityParser(): StreamParser {
	let sessionId: string | null = null;
	let response: string | null = null;
	let failure: string | null = null;
	const answer = () =>
		response !== null && !failure ? { text: response.trim(), sessionId } : null;
	return {
		event(o) {
			if (o.event === 'init') sessionId = str(o.conversation_id) ?? sessionId;
			else if (o.event === 'result') {
				const result = obj(o.result);
				sessionId = str(result?.conversation_id) ?? sessionId;
				if (result?.status === 'ERROR' || str(result?.error)) {
					failure = str(result?.error) ?? 'failed';
				} else response = str(result?.response);
			}
		},
		// The stream shows steps, not the text as it grows, so the answer appears when it is done.
		text: () => '',
		sessionId: () => sessionId,
		answer,
		finish(exit: Exit): ProviderReply | ProviderError {
			const reply = answer();
			if (reply) return reply;
			const message = failure ?? lastError(exit.stderr);
			const code = classify(`${message} ${exit.stderr}`, LOST);
			if (code === 'session_lost') {
				return new ProviderError('session_lost', 'Antigravity no longer has this conversation.');
			}
			return new ProviderError(code, message || `Antigravity exited with code ${exit.code}.`);
		}
	};
}

export function antigravityProvider(options: AntigravityOptions): Provider {
	return {
		id: 'antigravity',
		label: 'Antigravity',
		command: options.command,
		run(request, onText) {
			return runCli(
				this,
				antigravityArgs(options, request),
				null,
				request.cwd,
				antigravityParser(),
				onText
			);
		}
	};
}
