import net from 'node:net';
import type { Method, Methods, ServerEvent } from './core/protocol.ts';
import { paths } from './engine/paths.ts';

// A small client for the daemon's socket, used by the CLI and the Electron app.

export class DaemonError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

type CallParams<M extends Method> = Methods[M]['params'] extends void ? [] : [Methods[M]['params']];

export interface Client {
	call<M extends Method>(method: M, ...params: CallParams<M>): Promise<Methods[M]['result']>;
	onEvent(listener: (event: ServerEvent) => void): void;
	onClose(listener: () => void): void;
	close(): void;
}

export async function callDaemon<M extends Method>(
	method: M,
	...params: CallParams<M>
): Promise<Methods[M]['result']> {
	const client = await connect();
	try {
		return await client.call(method, ...params);
	} finally {
		client.close();
	}
}

export function connect(socketPath = paths.socket): Promise<Client> {
	return new Promise((resolve, reject) => {
		const socket = net.connect(socketPath);
		const pending = new Map<
			number,
			{ resolve: (v: unknown) => void; reject: (e: Error) => void }
		>();
		const events = new Set<(event: ServerEvent) => void>();
		const closed = new Set<() => void>();
		let nextId = 1;
		let buffer = '';

		socket.setEncoding('utf8');
		socket.once('error', (e: NodeJS.ErrnoException) => {
			const missing = e.code === 'ENOENT' || e.code === 'ECONNREFUSED';
			reject(
				missing
					? new DaemonError(
							'not_running',
							'Lull Sail is not running. Start it with: lull-sail daemon'
						)
					: e
			);
		});
		socket.on('data', (chunk: string) => {
			buffer += chunk;
			let nl: number;
			while ((nl = buffer.indexOf('\n')) !== -1) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				let message: Record<string, unknown>;
				try {
					message = JSON.parse(line);
				} catch {
					continue;
				}
				if ('event' in message) {
					for (const l of events) l(message as unknown as ServerEvent);
					continue;
				}
				const waiter = pending.get(message.id as number);
				if (!waiter) continue;
				pending.delete(message.id as number);
				const error = message.error as { code: string; message: string } | undefined;
				if (error) waiter.reject(new DaemonError(error.code, error.message));
				else waiter.resolve(message.result);
			}
		});
		socket.on('close', () => {
			for (const w of pending.values())
				w.reject(new DaemonError('closed', 'The daemon closed the connection.'));
			pending.clear();
			for (const l of closed) l();
		});
		socket.once('connect', () => {
			socket.on('error', () => {});
			resolve({
				call(method, ...params) {
					const id = nextId++;
					return new Promise((res, rej) => {
						pending.set(id, { resolve: res as (v: unknown) => void, reject: rej });
						socket.write(JSON.stringify({ id, method, params: params[0] }) + '\n');
					});
				},
				onEvent: (l) => void events.add(l),
				onClose: (l) => void closed.add(l),
				close: () => socket.end()
			});
		});
	});
}
