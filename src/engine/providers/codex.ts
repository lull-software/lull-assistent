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

export interface CodexOptions {
	command: string;
	model: string | null;
}

const LOST = /no rollout found|thread\/resume failed/i;

/**
 * Codex in exec mode, on the user's ChatGPT plan. The sandbox is read-only and approvals are
 * off, so a request can never change a file or wait for a prompt nobody will answer.
 * The prompt goes on stdin: Codex reads stdin whenever it is not a terminal.
 */
export function codexArgs(options: CodexOptions, request: ProviderRequest): string[] {
	const shared = [
		'--json',
		'--skip-git-repo-check',
		'-c',
		'approval_policy="never"',
		'-c',
		'sandbox_mode="read-only"'
	];
	if (options.model) shared.push('-m', options.model);
	return request.resume
		? ['exec', 'resume', ...shared, request.resume, '-']
		: ['exec', ...shared, '-'];
}

/** Codex has no flag for extra instructions: the first turn carries them, and resumed turns keep them. */
export function codexStdin(request: ProviderRequest): string {
	return request.resume ? request.prompt : firstTurnPrompt(request.instructions, request.prompt);
}

export function codexParser(): StreamParser {
	let sessionId: string | null = null;
	const messages: string[] = [];
	const messageIds: string[] = [];
	let failure: string | null = null;
	let completed = false;
	const answer = () => {
		const reply = messages.at(-1);
		return completed && !failure && reply !== undefined ? { text: reply.trim(), sessionId } : null;
	};
	return {
		event(o) {
			if (o.type === 'thread.started') sessionId = str(o.thread_id) ?? sessionId;
			else if (o.type === 'item.completed' || o.type === 'item.updated') {
				const item = obj(o.item);
				if (item?.type === 'agent_message') {
					const text = str(item.text) ?? '';
					const id = str(item.id);
					// One message per item id; an update replaces the earlier text of the same item.
					const at = id ? messageIds.indexOf(id) : -1;
					if (at >= 0) messages[at] = text;
					else {
						messageIds.push(id ?? `#${messages.length}`);
						messages.push(text);
					}
				}
			} else if (o.type === 'error') failure = str(o.message) ?? failure;
			else if (o.type === 'turn.failed')
				failure = str(obj(o.error)?.message) ?? failure ?? 'failed';
			else if (o.type === 'turn.completed') completed = true;
		},
		text: () => messages.at(-1) ?? '',
		sessionId: () => sessionId,
		answer,
		finish(exit: Exit): ProviderReply | ProviderError {
			const reply = answer();
			if (reply) return reply;
			const message = failure ?? lastError(exit.stderr);
			const code = classify(`${message} ${exit.stderr}`, LOST);
			if (code === 'session_lost') {
				return new ProviderError('session_lost', 'Codex no longer has this conversation.');
			}
			return new ProviderError(code, message || `Codex exited with code ${exit.code}.`);
		}
	};
}

export function codexProvider(options: CodexOptions): Provider {
	return {
		id: 'codex',
		label: 'Codex',
		command: options.command,
		run(request, onText) {
			return runCli(
				this,
				codexArgs(options, request),
				codexStdin(request),
				request.cwd,
				codexParser(),
				onText
			);
		}
	};
}
