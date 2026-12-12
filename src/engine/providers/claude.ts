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

export interface ClaudeOptions {
	command: string;
	model: string;
	/** Built-in tools Claude may use without asking. Web search by default; nothing that edits or runs code. */
	tools: string[];
}

const LOST = /no conversation found/i;

/**
 * Claude Code in print mode, on the user's own subscription. `--restricted` drops the tools that
 * run code or edit files and ignores settings files, so only the tools named here exist.
 */
export function claudeArgs(options: ClaudeOptions, request: ProviderRequest): string[] {
	const args = [
		'-p',
		'--output-format',
		'stream-json',
		'--verbose',
		'--include-partial-messages',
		'--restricted',
		'--strict-mcp-config',
		'--disable-slash-commands',
		'--tools',
		options.tools.join(','),
		'--model',
		options.model,
		'--append-system-prompt',
		request.instructions
	];
	if (options.tools.length) args.push('--allowedTools', options.tools.join(','));
	if (request.resume) args.push('--resume', request.resume);
	return args;
}

export function claudeParser(resume: string | null): StreamParser {
	let sessionId: string | null = null;
	let current = '';
	let result: string | null = null;
	let failure: string | null = null;
	return {
		event(o) {
			sessionId = str(o.session_id) ?? sessionId;
			if (o.type === 'stream_event') {
				const event = obj(o.event);
				// Each new message replaces the live text: a reply after a web search is the answer.
				if (event?.type === 'message_start') current = '';
				const delta = obj(event?.delta);
				if (event?.type === 'content_block_delta' && delta?.type === 'text_delta') {
					current += str(delta.text) ?? '';
				}
			} else if (o.type === 'result') {
				if (o.is_error === true) {
					const errors = Array.isArray(o.errors) ? o.errors.map(String).join(' ') : '';
					failure = str(o.result) ?? (errors || str(o.subtype) || 'error');
				} else result = str(o.result) ?? current;
			}
		},
		text: () => current,
		finish(exit: Exit): ProviderReply | ProviderError {
			if (result !== null && !failure) return { text: result.trim(), sessionId };
			const message = [failure, lastError(exit.stderr)].filter(Boolean).join(': ');
			const code = classify(`${message} ${exit.stderr}`, LOST);
			// A resume that failed before any turn ran means the session is gone.
			if (code === 'session_lost' || (resume && LOST.test(exit.stderr))) {
				return new ProviderError('session_lost', 'Claude no longer has this conversation.');
			}
			return new ProviderError(code, message || `Claude exited with code ${exit.code}.`);
		}
	};
}

export function claudeProvider(options: ClaudeOptions): Provider {
	return {
		id: 'claude',
		label: 'Claude',
		command: options.command,
		run(request, onText) {
			return runCli(
				this,
				claudeArgs(options, request),
				request.prompt,
				request.cwd,
				claudeParser(request.resume),
				onText
			);
		}
	};
}
