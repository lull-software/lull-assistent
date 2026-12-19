import type { ConfigInfo, Speaker, Status, T3Thread } from '../../../../src/core/protocol.ts';
import type { RouteId, TurnRecord } from '../../../../src/core/types.ts';
import type { Connection, LullApi } from '../../api.ts';

// The window's state: what the daemon last said, kept in sync through the main process.

const api = (window as unknown as { lull: LullApi }).lull;

export type Tab = 'home' | 'chat' | 'history';
export type View = Tab | 'settings';

const reason = (e: unknown) =>
	(e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

class Lull {
	connection = $state<Connection>({ state: 'connecting' });
	status = $state<Status | null>(null);
	history = $state<TurnRecord[]>([]);
	config = $state<ConfigInfo | null>(null);
	view = $state<View>('home');
	/** The last thing that went wrong in the window, shown until the next action. */
	error = $state<string | null>(null);
	/** The output devices, read again while Settings is open. */
	speakers = $state<Speaker[] | null>(null);
	speakersError = $state<string | null>(null);
	/** The T3 Code threads of the last week, read again when Home shows. */
	threads = $state<T3Thread[] | null>(null);
	threadsError = $state<string | null>(null);

	constructor() {
		api.onConnection((c) => this.#setConnection(c));
		api.onEvent((event) => {
			if (event.event === 'status') {
				this.status = event.data;
				return;
			}
			this.history = [...this.history.filter((t) => t.id !== event.data.id), event.data].slice(
				-200
			);
			// The turn may have changed the welcome or the files Sail may read.
			void this.#readConfig();
		});
		void api.connection().then((c) => this.#setConnection(c));
	}

	#setConnection(c: Connection) {
		const was = this.connection.state;
		this.connection = c;
		if (c.state === 'connected' && was !== 'connected') void this.refresh();
		if (c.state !== 'connected') this.status = null;
	}

	async #readConfig() {
		this.config = await api.call('config').catch(() => this.config);
	}

	async refresh() {
		await this.#try(async () => {
			// The status event may have gone out before this window was listening.
			this.status = await api.call('status');
			this.history = await api.call('history', { limit: 100 });
			this.config = await api.call('config');
		});
	}

	async #try(fn: () => Promise<unknown>) {
		this.error = null;
		try {
			await fn();
		} catch (e) {
			this.error = reason(e);
		}
	}

	listSpeakers = async () => {
		try {
			this.speakers = await api.call('speakers');
			this.speakersError = null;
		} catch (e) {
			this.speakersError = reason(e);
		}
	};

	listThreads = async () => {
		try {
			this.threads = await api.call('threads');
			this.threadsError = null;
		} catch (e) {
			this.threadsError = reason(e);
		}
	};

	toggleMute = () => this.#try(() => api.call('toggle'));
	cancel = () => this.#try(() => api.call('cancel'));
	answer = (allow: boolean) => this.#try(() => api.call('answer', { allow }));
	previewVoice = () => this.#try(() => api.call('previewVoice'));
	start = () => this.#try(() => api.startDaemon());
	open = (path: string) => this.#try(() => api.openPath(path));
	openLink = (url: string) => this.#try(() => api.openLink(url));
	say = (text: string, route: RouteId, aloud = false) =>
		this.#try(() => api.call('say', { text, route, aloud }));
	welcome = () => this.#try(() => api.call('welcome'));
	clearHistory = () =>
		this.#try(async () => {
			await api.call('clearHistory');
			this.history = [];
		});
	configure = (patch: Record<string, unknown>) =>
		this.#try(async () => {
			this.config = await api.call('configure', { patch });
		});
}

export const lull = new Lull();
