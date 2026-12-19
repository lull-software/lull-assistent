import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Config } from '../../core/config.ts';
import { DESKTOP_NOTE, T3_NOTE, TOOLS_NOTE, WELCOME_NOTE, filesNote } from '../../core/prompts.ts';
import { APPROVE_TOOL, LULL_SERVER, allowedTools, enabledServers } from '../../core/tools.ts';
import { paths } from '../paths.ts';
import { onPath, type Exit } from '../proc.ts';
import { startClaude, type ClaudeProcess } from './claude-process.ts';
import {
	ProviderError,
	classify,
	lastError,
	notInstalled,
	obj,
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
	ready: boolean;
}

/** MCP servers for Claude, written to a file only the user can read: their env may hold keys. */
export interface ClaudeMcp {
	file: string;
	allowed: string[];
	files: string[];
	t3: boolean;
	desktop: boolean;
}

export function mcpConfig(tools: Config['tools'], socket: string) {
	const cli = fileURLToPath(new URL('../../cli.ts', import.meta.url));
	const mcpServers: Record<
		string,
		{ command: string; args: string[]; env: Record<string, string> }
	> = {
		[LULL_SERVER]: {
			command: process.execPath,
			args: [cli, 'mcp'],
			env: {
				LULL_SAIL_SOCKET: socket,
				...(tools.t3 ? { LULL_T3: '1' } : {}),
				...(tools.desktop ? { LULL_DESKTOP: '1' } : {})
			}
		}
	};
	for (const [name, s] of enabledServers(tools.servers)) {
		mcpServers[name] = { command: s.command, args: s.args, env: s.env };
	}
	return { mcpServers };
}

export function writeMcpConfig(tools: Config['tools']): ClaudeMcp {
	const file = path.join(path.dirname(paths.socket), 'claude-mcp.json');
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.writeFileSync(file, JSON.stringify(mcpConfig(tools, paths.socket)), { mode: 0o600 });
	fs.chmodSync(file, 0o600);
	const { files, t3, desktop } = tools;
	return { file, allowed: allowedTools(tools), files, t3, desktop };
}

const LOST = /no conversation found/i;

/**
 * Claude Code in print mode, on the user's own subscription. `--restricted` drops the tools that
 * run code or edit files and ignores settings files, so only the tools named here and the
 * servers in the MCP config exist. A call to a tool that is not allowed outright goes to Sail's
 * approve tool, which asks the user.
 */
export function claudeArgs(
	options: Omit<ClaudeOptions, 'ready'>,
	request: Pick<ProviderRequest, 'instructions' | 'resume'>,
	mcp: ClaudeMcp | null = null
): string[] {
	const args = [
		'-p',
		'--input-format',
		'stream-json',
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
		mcp
			? request.instructions +
				TOOLS_NOTE +
				WELCOME_NOTE +
				filesNote(mcp.files) +
				(mcp.t3 ? T3_NOTE : '') +
				(mcp.desktop ? DESKTOP_NOTE : '')
			: request.instructions
	];
	const allowed = [...options.tools, ...(mcp?.allowed ?? [])];
	if (allowed.length) args.push('--allowedTools', allowed.join(','));
	if (mcp) args.push('--mcp-config', mcp.file, '--permission-prompt-tool', APPROVE_TOOL);
	if (request.resume) args.push('--resume', request.resume);
	return args;
}

export function claudeParser(
	resume: string | null,
	onTool: (name: string) => void = () => {}
): StreamParser {
	let sessionId: string | null = null;
	let current = '';
	let result: string | null = null;
	let failure: string | null = null;
	const answer = () => (result !== null && !failure ? { text: result.trim(), sessionId } : null);
	return {
		event(o) {
			sessionId = str(o.session_id) ?? sessionId;
			if (o.type === 'stream_event') {
				const event = obj(o.event);
				// Each new message replaces the live text: a reply after a web search is the answer.
				if (event?.type === 'message_start') current = '';
				const block = obj(event?.content_block);
				if (event?.type === 'content_block_start' && block?.type === 'tool_use') {
					onTool(str(block.name) ?? '');
				}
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
		sessionId: () => sessionId,
		answer,
		finish(exit: Exit): ProviderReply | ProviderError {
			const reply = answer();
			if (reply) return reply;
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

const IDLE_MS = 5 * 60_000;
const SPARE_CHECK_MS = 10 * 60_000;

/**
 * Keeps up to one Claude Code per conversation, and a spare that has started but was asked
 * nothing, so a new question finds one waiting.
 */
export function claudeProvider(options: ClaudeOptions, mcp: ClaudeMcp | null = null): Provider {
	interface Kept {
		key: string;
		/** Claude Code tells the model the date when it starts. */
		day: string;
		claude: ClaudeProcess;
		idle?: NodeJS.Timeout;
	}
	let spare: Kept | null = null;
	let kept: Kept[] = [];
	let wanted: { instructions: string; cwd: string } | null = null;
	let closed = false;

	const start = (instructions: string, cwd: string, resume: string | null): Kept | null => {
		const binary = onPath(options.command);
		if (!binary) return null;
		const args = claudeArgs(options, { instructions, resume }, mcp);
		return {
			key: instructions,
			day: new Date().toDateString(),
			claude: startClaude(binary, args, cwd, resume)
		};
	};
	const usable = (k: Kept | null, instructions: string) =>
		!!k && k.key === instructions && k.claude.alive && k.day === new Date().toDateString();

	const prepare = () => {
		if (closed || !wanted || !options.ready || usable(spare, wanted.instructions)) return;
		spare?.claude.close();
		spare = start(wanted.instructions, wanted.cwd, null);
	};
	const check = setInterval(prepare, SPARE_CHECK_MS).unref();

	const take = ({ instructions, cwd, resume }: ProviderRequest): Kept | null => {
		if (resume) {
			const same = kept.find(
				(k) => k.key === instructions && k.claude.sessionId === resume && k.claude.alive
			);
			if (same && !same.claude.busy) return same;
			same?.claude.close();
		} else if (usable(spare, instructions)) {
			const ready = spare!;
			spare = null;
			return ready;
		}
		return start(instructions, cwd, resume);
	};

	return {
		id: 'claude',
		label: 'Claude',
		command: options.command,
		ready(instructions, cwd) {
			wanted = { instructions, cwd };
			prepare();
		},
		run(request, onText) {
			const mine = take(request);
			if (!mine) return notInstalled(this);
			clearTimeout(mine.idle);
			for (const k of kept) if (k !== mine && k.key === mine.key) k.claude.close();
			kept = [...kept.filter((k) => k !== mine && k.claude.alive), mine];
			const parser = claudeParser(request.resume, request.onTool);
			const run = mine.claude.ask(request.prompt, parser, onText);
			void run.exited.then(() => {
				mine.idle = setTimeout(() => mine.claude.close(), IDLE_MS).unref();
				prepare();
			});
			return run;
		},
		close() {
			closed = true;
			clearInterval(check);
			spare?.claude.close();
			for (const k of kept) {
				clearTimeout(k.idle);
				k.claude.close();
			}
		}
	};
}
