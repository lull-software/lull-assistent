import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callDaemon } from '../client.ts';
import { clip } from '../core/messages.ts';
import { LULL_SERVER } from '../core/tools.ts';
import type { Tool } from './mcp.ts';
import { expandHome } from './paths.ts';

// Claude reads only the files in tools.files, and only the user's yes puts one there.

const TEXT = /\.(md|markdown|txt)$/i;
const MAX_DEPTH = 6;
const MAX_ENTRIES = 200_000;
const MAX_CHARS = 40_000;

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** ~/Notes/todo.md for a file in the home folder, as the user knows it. */
function shortPath(file: string, home: string): string {
	return file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : file;
}

/** Folders on a network drive: each one read there can take seconds. */
export function networkMounts(mountinfo: string): Set<string> {
	const mounts = new Set<string>();
	for (const line of mountinfo.split('\n')) {
		const [before, after] = line.split(' - ');
		if (!/^(fuse\.|nfs|cifs|smb|9p|davfs)/.test(after ?? '')) continue;
		mounts.add(before!.split(' ')[4]!.replaceAll('\\040', ' '));
	}
	return mounts;
}

/**
 * The text file the user means: by its path, or by words from its name and folders. Of several,
 * one whose whole name matches comes first, then the one changed last. By words it looks on this
 * computer only; a path may lead to a network drive.
 */
export function findFile(
	wanted: string,
	home = os.homedir(),
	skip = networkMounts(fs.readFileSync('/proc/self/mountinfo', 'utf8'))
): string | null {
	const direct = wanted.startsWith('~/') ? path.join(home, wanted.slice(2)) : wanted;
	if (path.isAbsolute(direct)) {
		try {
			const real = fs.realpathSync(direct);
			return TEXT.test(real) && fs.statSync(real).isFile() ? real : null;
		} catch {
			return null;
		}
	}
	const name = wanted.replace(TEXT, '');
	const words = name
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.map(squash);
	if (!words.length) return null;

	const found: { file: string; exact: boolean; changed: number }[] = [];
	let folders = [home];
	let entries = 0;
	for (let depth = 0; depth < MAX_DEPTH && folders.length; depth++) {
		const next: string[] = [];
		for (const folder of folders) {
			let list: fs.Dirent[];
			try {
				list = fs.readdirSync(folder, { withFileTypes: true });
			} catch {
				continue;
			}
			entries += list.length;
			if (entries > MAX_ENTRIES) break;
			for (const entry of list) {
				const file = path.join(folder, entry.name);
				if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
				if (entry.isDirectory() && !skip.has(file)) next.push(file);
				if (!entry.isFile() || !TEXT.test(entry.name)) continue;
				const base = squash(entry.name.replace(TEXT, ''));
				const whole = squash(path.relative(home, folder)) + base;
				if (!words.every((w) => whole.includes(w)) || !words.some((w) => base.includes(w)))
					continue;
				const changed = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
				found.push({ file, exact: base === squash(name), changed });
			}
		}
		folders = next;
	}
	found.sort((a, b) => Number(b.exact) - Number(a.exact) || b.changed - a.changed);
	return found[0]?.file ?? null;
}

export interface FileAccess {
	files(): Promise<string[]>;
	save(files: string[]): Promise<unknown>;
}

const daemonAccess: FileAccess = {
	files: async () => (await callDaemon('config')).config.tools.files,
	save: (files) => callDaemon('configure', { patch: { tools: { files } } })
};

export function fileTools(access: FileAccess = daemonAccess, home = os.homedir()) {
	/** What the user was asked about, so a yes never opens another file than the one they saw. */
	const asked = new Map<string, string>();

	const describe = (name: string, input: Record<string, unknown>) => {
		if (name !== `mcp__${LULL_SERVER}__allow_file`) return null;
		const wanted = typeof input.name === 'string' ? input.name.trim() : '';
		const file = findFile(wanted, home);
		if (!file) throw new Error(`no Markdown or text file matches "${clip(wanted, 80)}"`);
		asked.set(wanted, shortPath(file, home));
		return {
			title: `Read ${clip(asked.get(wanted)!, 290)}`,
			detail: 'From now on, when you ask for it and for your welcome.'
		};
	};

	const tools: Tool[] = [
		{
			name: 'read_file',
			description: 'Reads a Markdown or text file the user lets Sail read.',
			inputSchema: {
				type: 'object',
				properties: { path: { type: 'string' } },
				required: ['path']
			},
			annotations: { readOnlyHint: true },
			async call(args) {
				const file = (await access.files()).find((f) => f === args.path);
				if (!file) throw new Error('The user does not let Sail read that file. Use allow_file.');
				const text = fs.readFileSync(expandHome(file), 'utf8');
				return text.length > MAX_CHARS
					? `${text.slice(0, MAX_CHARS)}\n\n[The file goes on. Only its start is here.]`
					: text || 'The file is empty.';
			}
		},
		{
			name: 'allow_file',
			description:
				'Finds a Markdown or text file in the home folder and asks the user whether Sail may ' +
				'read it from now on. Returns its path for read_file.',
			inputSchema: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description:
							'Its path, or words from its name and, when the user named one, its folder, ' +
							'such as "todo" or "notes groceries".'
					}
				},
				required: ['name']
			},
			async call(args) {
				const file = asked.get(typeof args.name === 'string' ? args.name.trim() : '');
				if (!file) throw new Error('The user was not asked about that file.');
				const files = await access.files();
				if (!files.includes(file)) await access.save([...files, file]);
				return `Sail may read ${file} from now on.`;
			}
		}
	];
	return { tools, describe };
}
