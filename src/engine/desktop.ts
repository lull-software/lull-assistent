import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clip } from '../core/messages.ts';
import { LULL_SERVER } from '../core/tools.ts';
import type { Tool } from './mcp.ts';
import { onPath } from './proc.ts';

// Sail's desktop tools: open an app, play or pause what plays, set the volume. Each runs one
// fixed program with arguments Sail checked, so Claude never runs a command of its own.

export type Run = (command: string, args: string[]) => Promise<string>;

export const runCommand: Run = (command, args) =>
	new Promise((resolve, reject) => {
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		let out = '';
		let err = '';
		child.stdout.on('data', (d) => (out += d));
		child.stderr.on('data', (d) => (err += d));
		child.on('error', reject);
		child.on('close', (code) =>
			code === 0
				? resolve(out)
				: reject(new Error(err.trim().split('\n').at(-1) || `${command} exited with code ${code}`))
		);
	});

export interface App {
	/** The desktop file id, such as org.mozilla.firefox.desktop. */
	id: string;
	name: string;
	file: string;
}

/** The name a launcher shows for a desktop entry, or null when it shows none. */
export function entryName(text: string): string | null {
	const group = /^\[Desktop Entry\][^\S\n]*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(text)?.[1] ?? '';
	const get = (key: string) =>
		new RegExp(`^${key}[^\\S\\n]*=[^\\S\\n]*(.*)$`, 'm').exec(group)?.[1]?.trim();
	if (get('Type') !== 'Application' || get('NoDisplay') === 'true' || get('Hidden') === 'true') {
		return null;
	}
	return get('Name') || null;
}

/** The apps a launcher lists. The user's own folder comes first, and its entries hide others. */
export function listApps(env: NodeJS.ProcessEnv = process.env): App[] {
	const home = env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
	const dirs = [home, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':')];
	const seen = new Map<string, App | null>();
	for (const dir of dirs) {
		const folder = path.join(dir, 'applications');
		let files: string[];
		try {
			files = fs.readdirSync(folder, { recursive: true, encoding: 'utf8' });
		} catch {
			continue;
		}
		for (const file of files.sort()) {
			if (!file.endsWith('.desktop')) continue;
			const id = file.replaceAll(path.sep, '-');
			if (seen.has(id)) continue;
			let name: string | null = null;
			try {
				name = entryName(fs.readFileSync(path.join(folder, file), 'utf8'));
			} catch {
				// An entry Sail cannot read is not listed.
			}
			seen.set(id, name ? { id, name, file: path.join(folder, file) } : null);
		}
	}
	return [...seen.values()].filter((a): a is App => a !== null);
}

const plain = (s: string) =>
	s
		.toLowerCase()
		.replace(/\.desktop$/, '')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();

/** The app with this name, or the apps it could be: the same name first, then a part of one. */
export function findApp(apps: App[], name: string): App | App[] {
	const want = plain(name);
	if (!want) return [];
	const words = (a: App) => [plain(a.name), plain(a.id)];
	const exact = apps.filter((a) => words(a).some((w) => w === want || w.endsWith(` ${want}`)));
	if (exact.length) return exact[0]!;
	const part = apps.filter((a) => words(a).some((w) => w.includes(want)));
	return part.length === 1 ? part[0]! : part;
}

/** Starts the app in a unit of its own, so it outlives Sail's service and Claude Code. */
export function launchCommand(app: App, uwsm: boolean): [string, string[]] {
	return uwsm
		? ['uwsm', ['app', '-t', 'service', '--', app.id]]
		: [
				'systemd-run',
				['--user', '--collect', '--quiet', '-p', 'ExitType=cgroup', '--', 'gio', 'launch', app.file]
			];
}

const MPRIS = 'org.mpris.MediaPlayer2';
const MPRIS_PATH = '/org/mpris/MediaPlayer2';
const PLAYER = `${MPRIS}.Player`;

export interface Player {
	bus: string;
	name: string;
	status: 'Playing' | 'Paused' | 'Stopped';
	/** "Artist - Title", or the title alone. */
	track: string | null;
}

type Json = { type?: string; data?: unknown };

async function readPlayer(run: Run, bus: string): Promise<Player> {
	const get = async (iface: string, prop: string) =>
		(
			JSON.parse(
				await run('busctl', [
					'--user',
					'--json=short',
					'get-property',
					bus,
					MPRIS_PATH,
					iface,
					prop
				])
			) as Json
		).data;
	const status = await get(PLAYER, 'PlaybackStatus').catch(() => 'Stopped');
	const name = await get(MPRIS, 'Identity').catch(() => null);
	const meta = ((await get(PLAYER, 'Metadata').catch(() => null)) ?? {}) as Record<string, Json>;
	const title = typeof meta['xesam:title']?.data === 'string' ? meta['xesam:title'].data : null;
	const artists = Array.isArray(meta['xesam:artist']?.data) ? meta['xesam:artist'].data : [];
	return {
		bus,
		name: typeof name === 'string' && name ? name : bus.slice(MPRIS.length + 1).split('.')[0]!,
		status: status === 'Playing' || status === 'Paused' ? status : 'Stopped',
		track: title ? [artists.join(', '), title].filter(Boolean).join(' - ') : null
	};
}

export async function listPlayers(run: Run): Promise<Player[]> {
	const names = (JSON.parse(await run('busctl', ['--user', '--json=short', 'list'])) as Json[])
		.map((e) => e as { name?: unknown; connection?: unknown })
		.filter((e) => typeof e.name === 'string' && e.name.startsWith(`${MPRIS}.`))
		.filter((e) => e.connection !== '(activatable)')
		.map((e) => e.name as string);
	return Promise.all(names.map((bus) => readPlayer(run, bus)));
}

/** The player a command is for: the one named, else the one that plays, else one that is paused. */
export function pickPlayer(players: Player[], name?: string): Player | null {
	if (name) {
		const want = plain(name);
		return players.find((p) => plain(p.name).includes(want) || plain(p.bus).includes(want)) ?? null;
	}
	return (
		players.find((p) => p.status === 'Playing') ??
		players.find((p) => p.status === 'Paused') ??
		players[0] ??
		null
	);
}

const SINK = '@DEFAULT_AUDIO_SINK@';

export function parseVolume(out: string): { level: number; muted: boolean } | null {
	const m = /Volume:\s*([\d.]+)(\s*\[MUTED\])?/.exec(out);
	return m ? { level: Math.round(Number(m[1]) * 100), muted: !!m[2] } : null;
}

const ACTIONS = { play: 'Play', pause: 'Pause', next: 'Next', previous: 'Previous' } as const;
const DONE = {
	play: 'Playing',
	pause: 'Paused',
	next: 'Skipped to the next track in',
	previous: 'Went back a track in'
};

const OPEN_APP = `mcp__${LULL_SERVER}__open_app`;
const MEDIA = `mcp__${LULL_SERVER}__media`;
const SET_VOLUME = `mcp__${LULL_SERVER}__set_volume`;

/** The question for a desktop tool, in the words the user would use. Null for any other tool. */
export function describeDesktop(
	name: string,
	input: Record<string, unknown>
): { title: string; detail: string } | null {
	const said = (v: unknown) => clip(typeof v === 'string' ? v : '', 200);
	if (name === OPEN_APP) return { title: `Open ${said(input.name) || 'an app'}`, detail: '' };
	if (name === MEDIA) {
		const player = said(input.player);
		const what = player || 'the music';
		const where = player ? ` in ${player}` : '';
		const title = {
			play: `Play ${what}`,
			pause: `Pause ${what}`,
			next: `Skip to the next track${where}`,
			previous: `Go back a track${where}`
		}[input.action as string];
		return { title: title ?? `Control ${what}`, detail: '' };
	}
	if (name === SET_VOLUME) {
		const title =
			input.mute === true
				? 'Mute the sound'
				: typeof input.level === 'number'
					? `Set the volume to ${Math.round(input.level)}%`
					: 'Change the volume';
		return { title, detail: '' };
	}
	return null;
}

export function desktopTools(
	run: Run = runCommand,
	apps: () => App[] = () => listApps(),
	uwsm: () => boolean = () => onPath('uwsm') !== null
): Tool[] {
	const volume = async () => {
		const v = parseVolume(await run('wpctl', ['get-volume', SINK]));
		if (!v) throw new Error('PipeWire did not say the volume.');
		return v;
	};
	const sayVolume = (v: { level: number; muted: boolean }) =>
		v.muted ? `The sound is muted, at ${v.level}%.` : `The volume is ${v.level}%.`;
	const players = () => listPlayers(run).catch(() => [] as Player[]);

	return [
		{
			name: 'desktop_status',
			description: 'Says how loud the sound is and what plays in which app.',
			inputSchema: { type: 'object', properties: {} },
			annotations: { readOnlyHint: true },
			async call() {
				const lines = [await volume().then(sayVolume, (e: Error) => e.message)];
				for (const p of await players()) {
					const what = p.track ? `: ${p.track}` : '';
					lines.push(
						`${p.name} ${p.status === 'Stopped' ? 'is stopped' : `is ${p.status.toLowerCase()}`}${what}.`
					);
				}
				if (lines.length === 1) lines.push('No app plays anything.');
				return lines.join('\n');
			}
		},
		{
			name: 'open_app',
			description:
				'Opens an installed app by the name its launcher shows, such as Firefox or Spotify. ' +
				'The user may be asked first.',
			inputSchema: {
				type: 'object',
				properties: { name: { type: 'string', description: 'The name of the app.' } },
				required: ['name']
			},
			async call(args) {
				const name = typeof args.name === 'string' ? args.name : '';
				const found = findApp(apps(), name);
				if (Array.isArray(found)) {
					if (!found.length) throw new Error(`No app is called "${clip(name, 80)}".`);
					const names = found.slice(0, 8).map((a) => a.name);
					throw new Error(`More than one app has that name: ${names.join(', ')}. Pick one.`);
				}
				const [command, argv] = launchCommand(found, uwsm());
				await run(command, argv);
				return `Opened ${found.name}.`;
			}
		},
		{
			name: 'media',
			description:
				'Plays, pauses or skips in a music or video app, through MPRIS. Without a player, ' +
				'the one that plays, or else the one that was paused. The user may be asked first.',
			inputSchema: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: Object.keys(ACTIONS) },
					player: {
						type: 'string',
						description: 'The app, such as Spotify, if the user named one.'
					}
				},
				required: ['action']
			},
			async call(args) {
				const action = args.action as keyof typeof ACTIONS;
				if (!Object.hasOwn(ACTIONS, action))
					throw new Error('action is play, pause, next or previous.');
				const player = pickPlayer(
					await players(),
					typeof args.player === 'string' ? args.player : undefined
				);
				if (!player) throw new Error('No music or video app is running. open_app can start one.');
				await run('busctl', ['--user', 'call', player.bus, MPRIS_PATH, PLAYER, ACTIONS[action]]);
				return `${DONE[action]} ${player.name}.`;
			}
		},
		{
			name: 'set_volume',
			description:
				'Sets the volume of the default output: to a level from 0 to 100, or up or down by a ' +
				'change, which also unmutes it; or mutes or unmutes it. The user may be asked first.',
			inputSchema: {
				type: 'object',
				properties: {
					level: { type: 'number', minimum: 0, maximum: 100 },
					change: { type: 'number', minimum: -100, maximum: 100 },
					mute: { type: 'boolean' }
				}
			},
			async call(args) {
				const { level, change, mute } = args;
				if (typeof level === 'number' && Number.isFinite(level)) {
					const to = Math.min(100, Math.max(0, Math.round(level))) / 100;
					await run('wpctl', ['set-volume', '-l', '1.0', SINK, to.toFixed(2)]);
				} else if (typeof change === 'number' && Number.isFinite(change) && change !== 0) {
					const by = Math.min(100, Math.abs(Math.round(change)));
					await run('wpctl', ['set-volume', '-l', '1.0', SINK, `${by}%${change > 0 ? '+' : '-'}`]);
				} else if (typeof mute !== 'boolean') {
					throw new Error('Give a level, a change or mute.');
				}
				const muted = typeof mute === 'boolean' ? mute : false;
				await run('wpctl', ['set-mute', SINK, muted ? '1' : '0']);
				return sayVolume(await volume());
			}
		}
	];
}
