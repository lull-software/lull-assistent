import { createInterface } from 'node:readline';
import { connect } from '../client.ts';
import { describeTool } from '../core/tools.ts';
import { obj, str } from './providers/provider.ts';

// Sail's own MCP server, started by Claude Code for each request (`lull-sail mcp`). It
// speaks JSON-RPC over stdin and stdout, one message per line, which is all MCP's stdio
// transport needs.

export interface Tool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean };
	call(args: Record<string, unknown>): Promise<string>;
}

type Question = { title: string; detail: string; tool?: string };
type Ask = (question: Question) => Promise<{ allow: boolean; reason: string }>;
type Describe = (name: string, input: Record<string, unknown>) => Promise<Question>;

export const askDaemon: Ask = async (question) => {
	const client = await connect();
	try {
		return await client.call('ask', question);
	} finally {
		client.close();
	}
};

/** Claude Code's permission prompt: its answer must be JSON that allows or denies the call. */
export function approveTool(
	ask: Ask,
	describe: Describe = async (name, input) => describeTool(name, input)
): Tool {
	return {
		name: 'approve',
		description: 'Asks the user whether a tool call may run.',
		inputSchema: {
			type: 'object',
			properties: {
				tool_name: { type: 'string' },
				input: { type: 'object' },
				tool_use_id: { type: 'string' }
			},
			required: ['tool_name', 'input']
		},
		async call(args) {
			const input = obj(args.input) ?? {};
			let answer: { allow: boolean; reason: string };
			try {
				const tool = str(args.tool_name) ?? 'a tool';
				answer = await ask({ ...(await describe(tool, input)), tool });
			} catch (e) {
				answer = { allow: false, reason: `Sail could not ask the user: ${(e as Error).message}` };
			}
			return JSON.stringify(
				answer.allow
					? { behavior: 'allow', updatedInput: input }
					: { behavior: 'deny', message: answer.reason }
			);
		}
	};
}

export function serveMcp(
	tools: Tool[],
	version: string,
	input: NodeJS.ReadableStream = process.stdin,
	output: NodeJS.WritableStream = process.stdout
): Promise<void> {
	const send = (message: unknown): void => void output.write(JSON.stringify(message) + '\n');
	const lines = createInterface({ input });
	const pending = new Set<Promise<void>>();

	async function handle(m: Record<string, unknown>) {
		const id = m.id;
		if (id === undefined || id === null) return; // a notification
		const params = obj(m.params) ?? {};
		const reply = (result: unknown) => send({ jsonrpc: '2.0', id, result });
		switch (m.method) {
			case 'initialize':
				return reply({
					protocolVersion: str(params.protocolVersion) ?? '2025-06-18',
					capabilities: { tools: {} },
					serverInfo: { name: 'lull', version }
				});
			case 'ping':
				return reply({});
			case 'tools/list':
				return reply({ tools: tools.map(({ call: _, ...tool }) => tool) });
			case 'tools/call': {
				const tool = tools.find((t) => t.name === params.name);
				if (!tool) {
					return send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool.' } });
				}
				try {
					const text = await tool.call(obj(params.arguments) ?? {});
					return reply({ content: [{ type: 'text', text }] });
				} catch (e) {
					return reply({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
				}
			}
			default:
				send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found.' } });
		}
	}

	lines.on('line', (line) => {
		let m: unknown;
		try {
			m = JSON.parse(line);
		} catch {
			return void send({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: 'Parse error.' }
			});
		}
		const message = obj(m);
		if (!message) return;
		const p = handle(message).finally(() => pending.delete(p));
		pending.add(p);
	});
	return new Promise((resolve) => {
		lines.on('close', () => void Promise.allSettled([...pending]).then(() => resolve()));
	});
}
