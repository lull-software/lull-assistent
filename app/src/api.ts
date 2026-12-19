import type { Method, Methods, ServerEvent } from '../../src/core/protocol.ts';

// What the window may ask of the main process. The main process holds the socket; the window
// never touches Node or the daemon directly.

export type Connection =
	| { state: 'connecting' }
	| { state: 'connected' }
	| { state: 'starting' }
	| { state: 'offline'; reason: string; canStart: boolean };

/** Every daemon method the window may call. `subscribe` belongs to the main process. */
export const WINDOW_METHODS = [
	'status',
	'mute',
	'unmute',
	'toggle',
	'cancel',
	'say',
	'welcome',
	'history',
	'clearHistory',
	'config',
	'configure',
	'answer',
	'previewVoice',
	'speakers',
	'threads'
] as const satisfies readonly Method[];

export type WindowMethod = (typeof WINDOW_METHODS)[number];

export interface LullApi {
	call<M extends WindowMethod>(
		method: M,
		params?: Methods[M]['params']
	): Promise<Methods[M]['result']>;
	onEvent(listener: (event: ServerEvent) => void): () => void;
	onConnection(listener: (connection: Connection) => void): () => void;
	connection(): Promise<Connection>;
	startDaemon(): Promise<void>;
	/** Opens an idea note or the ideas folder in the default app. */
	openPath(path: string): Promise<void>;
	/** Opens a T3 Code thread's link in the browser. */
	openLink(url: string): Promise<void>;
}
