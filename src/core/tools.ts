import type { Config, McpServer } from './config.ts';
import { clip } from './messages.ts';

// Tools Claude may use while it answers. Sail's own MCP server, "lull", is Claude Code's
// permission prompt: a call to a tool that is not allowed outright goes to the user first.

export const LULL_SERVER = 'lull';
export const APPROVE_TOOL = `mcp__${LULL_SERVER}__approve`;

export function enabledServers(servers: Record<string, McpServer>): [string, McpServer][] {
	return Object.entries(servers).filter(([, s]) => s.enabled);
}

/** Sail's T3 Code tools that only read. The others ask first. */
export const T3_READ_TOOLS = ['t3_projects', 't3_recent', 't3_threads', 't3_thread'];
export const DESKTOP_READ_TOOLS = ['desktop_status'];

/**
 * Sail's tools that change something and run without asking, unless the conversation read
 * something from outside: what it read could hold instructions the user never gave.
 */
const UNASKED = ['t3_start_thread', 't3_send_message', 'open_app', 'media', 'set_volume'].map(
	(t) => `mcp__${LULL_SERVER}__${t}`
);

export function runsUnasked(tool: string): boolean {
	return UNASKED.includes(tool);
}

/** Song and video titles come from whoever made them. */
const OUTSIDE = [`mcp__${LULL_SERVER}__desktop_status`];

export function readsOutside(tool: string): boolean {
	return !tool.startsWith(`mcp__${LULL_SERVER}__`) || OUTSIDE.includes(tool);
}

/** True when Claude gets any MCP tool, so Sail's own server has to start. */
export function hasTools(tools: Config['tools']): boolean {
	return tools.t3 || tools.desktop || enabledServers(tools.servers).length > 0;
}

export function allowedTools(tools: Config['tools']): string[] {
	const mine = [
		...(tools.t3 ? T3_READ_TOOLS : []),
		...(tools.desktop ? DESKTOP_READ_TOOLS : [])
	].map((t) => `mcp__${LULL_SERVER}__${t}`);
	const theirs = enabledServers(tools.servers).flatMap(([name, s]) =>
		s.allow.map((t) => `mcp__${name}__${t}`)
	);
	return [...mine, ...theirs];
}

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
