import type { McpServer } from './config.ts';
import { clip } from './messages.ts';

// Tools Claude may use while it answers. Lull's own MCP server, "lull", is Claude Code's
// permission prompt: a call to a tool that is not allowed outright goes to the user first.

export const LULL_SERVER = 'lull';
/** The tool Claude Code calls to ask whether another tool may run. */
export const APPROVE_TOOL = `mcp__${LULL_SERVER}__approve`;

export function enabledServers(servers: Record<string, McpServer>): [string, McpServer][] {
	return Object.entries(servers).filter(([, s]) => s.enabled);
}

export function allowedTools(servers: Record<string, McpServer>): string[] {
	return enabledServers(servers).flatMap(([name, s]) => s.allow.map((t) => `mcp__${name}__${t}`));
}

/** What the user reads before a tool runs: what would happen, and the input it would get. */
export function describeTool(
	name: string,
	input: Record<string, unknown>
): { title: string; detail: string } {
	const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [null, null, name];
	const title = server ? `Use ${tool} from ${server}` : `Use ${tool}`;
	const detail = Object.entries(input)
		.map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
		.join('\n');
	return { title: clip(title, 300), detail: clip(detail, 2000) };
}
