import {
	ProviderError,
	str,
	TURN_TIMEOUT_MS,
	type OnText,
	type ProviderReply,
	type ProviderRun,
	type StreamParser
} from './provider.ts';
import { childEnv, jsonLines, spawnTracked } from '../proc.ts';

// One Claude Code that stays up between questions. It reads a JSON message per line and answers
// each with a stream that ends in a "result" event, so a question does not wait for Claude Code
// and its MCP servers to start, and can be interrupted without losing the conversation.

/** An interrupted Claude that has not stopped by then is ended. */
const INTERRUPT_MS = 2000;

export interface ClaudeProcess {
	readonly alive: boolean;
	/** True from a question until its stream has ended, also after an abort. */
	readonly busy: boolean;
	readonly sessionId: string | null;
	ask(prompt: string, parser: StreamParser, onText: OnText): ProviderRun;
	/** Ends it now, or once the answer it is giving is in. */
	close(): void;
}

interface Asked {
	parser: StreamParser;
	onText: OnText;
	shown: string;
	settle(result: ProviderReply | ProviderError): void;
	aborted: boolean;
}

export function startClaude(
	binary: string,
	args: string[],
	cwd: string,
	resume: string | null
): ClaudeProcess {
	const proc = spawnTracked(binary, args, {
		cwd,
		env: childEnv(),
		stdio: ['pipe', 'pipe', 'pipe']
	});
	const { stdin } = proc.child;
	stdin!.on('error', () => {});
	const send = (message: object) => stdin!.write(JSON.stringify(message) + '\n');
	let alive = true;
	let closing = false;
	let sessionId = resume;
	let asked: Asked | null = null;
	const kill = () => {
		closing = true;
		proc.kill();
	};

	const end = (result: ProviderReply | ProviderError) => {
		const was = asked;
		asked = null;
		was?.settle(result);
		if (closing || (result instanceof ProviderError && !was?.aborted)) kill();
	};

	jsonLines(proc.child, (o) => {
		sessionId = str(o.session_id) ?? sessionId;
		if (!asked) return;
		asked.parser.event(o);
		const text = asked.parser.text();
		if (text !== asked.shown && !asked.aborted) {
			asked.shown = text;
			asked.onText(text, asked.parser.sessionId());
		}
		if (o.type === 'result') end(asked.parser.finish({ code: 0, signal: null, stderr: '' }));
	});
	void proc.exited.then((exit) => {
		alive = false;
		if (asked) end(asked.parser.finish(exit));
	});

	return {
		get alive() {
			return alive && !closing;
		},
		get busy() {
			return asked !== null;
		},
		get sessionId() {
			return sessionId;
		},
		ask(prompt, parser, onText) {
			let abort = () => {};
			let ended = () => {};
			const exited = new Promise<void>((resolve) => (ended = resolve));
			const done = new Promise<ProviderReply>((resolve, reject) => {
				const timer = setTimeout(() => {
					reject(new ProviderError('timeout', 'Claude took longer than 5 minutes.'));
					kill();
				}, TURN_TIMEOUT_MS);
				const mine: Asked = {
					parser,
					onText,
					shown: '',
					aborted: false,
					settle(result) {
						clearTimeout(timer);
						if (result instanceof ProviderError) reject(result);
						else resolve(result);
						ended();
					}
				};
				asked = mine;
				abort = () => {
					if (asked !== mine || mine.aborted) return;
					mine.aborted = true;
					reject(new ProviderError('aborted', 'Cancelled.'));
					send({ type: 'control_request', request_id: 'stop', request: { subtype: 'interrupt' } });
					setTimeout(() => asked === mine && kill(), INTERRUPT_MS).unref();
				};
				send({ type: 'user', message: { role: 'user', content: prompt } });
			});
			return { done, exited, abort };
		},
		close() {
			closing = true;
			if (!asked || asked.aborted) proc.kill();
		}
	};
}
