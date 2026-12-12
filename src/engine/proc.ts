import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** The full path of a command on PATH, or null. Absolute and relative paths are checked as they are. */
export function onPath(command: string): string | null {
	if (command.includes('/')) return fs.existsSync(command) ? path.resolve(command) : null;
	for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
		if (!dir) continue;
		const p = path.join(dir, command);
		try {
			fs.accessSync(p, fs.constants.X_OK);
			return p;
		} catch {}
	}
	return null;
}

/**
 * The environment for a provider CLI. Variables a parent Claude Code session or Electron sets
 * would make the child join that session or run as plain Node (T3 Code strips the same ones).
 */
export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env, ...extra };
	for (const key of Object.keys(env)) {
		if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE_') || key === 'CLAUDE_PID')
			delete env[key];
	}
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.ELECTRON_NO_ATTACH_CONSOLE;
	return env;
}

/**
 * Reads newline-delimited JSON from a stream. Lines that are not a JSON object are skipped:
 * version-manager shims print plain text on stdout before the CLI starts.
 */
export function jsonLines(child: ChildProcess, onObject: (o: Record<string, unknown>) => void) {
	let buffer = '';
	child.stdout!.setEncoding('utf8');
	child.stdout!.on('data', (chunk: string) => {
		buffer += chunk;
		let nl: number;
		while ((nl = buffer.indexOf('\n')) !== -1) {
			const line = buffer.slice(0, nl).trim();
			buffer = buffer.slice(nl + 1);
			if (!line.startsWith('{')) continue;
			try {
				const o = JSON.parse(line);
				if (o && typeof o === 'object') onObject(o);
			} catch {}
		}
	});
}

export interface Exit {
	code: number | null;
	signal: NodeJS.Signals | null;
	stderr: string;
}

/** Spawns a command and resolves when it exits, keeping the last 4 KB of stderr. */
export function spawnTracked(command: string, args: string[], options: SpawnOptions) {
	const child = spawn(command, args, { ...options, detached: true });
	let stderr = '';
	child.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4096)));
	const exited = new Promise<Exit>((resolve) => {
		child.on('error', (e) => resolve({ code: null, signal: null, stderr: String(e.message) }));
		child.on('exit', (code, signal) => resolve({ code, signal, stderr }));
	});
	/** Stops the whole process group, so tools the CLI started stop too. */
	const kill = () => {
		if (child.pid === undefined || child.exitCode !== null) return;
		try {
			process.kill(-child.pid, 'SIGTERM');
		} catch {}
		setTimeout(() => {
			try {
				if (child.exitCode === null && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
			} catch {}
		}, 2000).unref();
	};
	return { child, exited, kill };
}
