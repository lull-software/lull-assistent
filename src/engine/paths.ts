import os from 'node:os';
import path from 'node:path';

const home = os.homedir();
const xdg = (name: string, fallback: string) => process.env[name] || path.join(home, fallback);

export const APP = 'lull-assistent';

export const paths = {
	config: path.join(xdg('XDG_CONFIG_HOME', '.config'), APP, 'config.json'),
	data: path.join(xdg('XDG_DATA_HOME', '.local/share'), APP),
	state: path.join(xdg('XDG_STATE_HOME', '.local/state'), APP),
	models: path.join(xdg('XDG_DATA_HOME', '.local/share'), APP, 'models'),
	/** The folder the provider CLIs run in, so their sessions can be resumed. */
	workspace: path.join(xdg('XDG_DATA_HOME', '.local/share'), APP, 'workspace'),
	history: path.join(xdg('XDG_STATE_HOME', '.local/state'), APP, 'history.jsonl'),
	sounds: path.join(xdg('XDG_CACHE_HOME', '.cache'), APP, 'sounds'),
	socket:
		process.env.LULL_ASSISTENT_SOCKET ||
		(process.env.XDG_RUNTIME_DIR
			? path.join(process.env.XDG_RUNTIME_DIR, APP, 'daemon.sock')
			: path.join(os.tmpdir(), `${APP}-${os.userInfo().uid}`, 'daemon.sock'))
};

export function expandHome(p: string): string {
	return p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p;
}
