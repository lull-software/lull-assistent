import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '../../core/config.ts';
import { TOOLS_NOTE } from '../../core/prompts.ts';
import { APPROVE_TOOL, LULL_SERVER, allowedTools, enabledServers } from '../../core/tools.ts';
import { paths } from '../paths.ts';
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

/** MCP servers for Claude, written to a file only the user can read: their env may hold keys. */
export interface ClaudeMcp {
	file: string;
	/** MCP tools that run without asking. */
	allowed: string[];
}

/** The MCP config Claude Code reads with --mcp-config: Lull's own server, then the user's. */
export function mcpConfig(servers: Record<string, McpServer>, socket: string) {
	const cli = fileURLToPath(new URL('../../cli.ts', import.meta.url));
	const mcpServers: Record<
		string,
		{ command: string; args: string[]; env: Record<string, string> }
	> = {
		[LULL_SERVER]: {
			command: process.execPath,
			args: [cli, 'mcp'],
			env: { LULL_ASSISTENT_SOCKET: socket }
		}
	};
	for (const [name, s] of enabledServers(servers)) {
		mcpServers[name] = { command: s.command, args: s.args, env: s.env };
	}
	return { mcpServers };
}

/** Writes the MCP config next to the socket, or returns null when no server is on. */
export function writeMcpConfig(servers: Record<string, McpServer>): ClaudeMcp | null {
	if (!enabledServers(servers).length) return null;
	const file = path.join(path.dirname(paths.socket), 'claude-mcp.json');
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.writeFileSync(file, JSON.stringify(mcpConfig(servers, paths.socket)), { mode: 0o600 });
	fs.chmodSync(file, 0o600);
	return { file, allowed: allowedTools(servers) };
}

const LOST = /no conversation found/i;

/**
 * Claude Code in print mode, on the user's own subscription. `--restricted` drops the tools that
 * run code or edit files and ignores settings files, so only the tools named here and the
 * servers in the MCP config exist. A call to a tool that is not allowed outright goes to Lull's
 * approve tool, which asks the user.
 */
export function claudeArgs(
	options: ClaudeOptions,
	request: ProviderRequest,
	mcp: ClaudeMcp | null = null
): string[] {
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
		mcp ? request.instructions + TOOLS_NOTE : request.instructions
	];
	const allowed = [...options.tools, ...(mcp?.allowed ?? [])];
	if (allowed.length) args.push('--allowedTools', allowed.join(','));
	if (mcp) args.push('--mcp-config', mcp.file, '--permission-prompt-tool', APPROVE_TOOL);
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

export function claudeProvider(options: ClaudeOptions, mcp: ClaudeMcp | null = null): Provider {
	return {
		id: 'claude',
		label: 'Claude',
		command: options.command,
		run(request, onText) {
			return runCli(
				this,
				claudeArgs(options, request, mcp),
				request.prompt,
				request.cwd,
				claudeParser(request.resume),
				onText
			);
		}
	};
}
