import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/core/config.ts';
import { allowedTools, readsOutside, runsUnasked } from '../src/core/tools.ts';
import {
	describeDesktop,
	desktopTools,
	entryName,
	findApp,
	launchCommand,
	listApps,
	parseVolume,
	type App,
	type Run
} from '../src/engine/desktop.ts';
import { claudeArgs, mcpConfig } from '../src/engine/providers/claude.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-desktop-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const entry = (name: string, more = '') =>
	`[Desktop Entry]\nType=Application\nName=${name}\nExec=${name.toLowerCase()} %U\n${more}`;
const write = (file: string, text: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
};

const APPS: App[] = [
	{ id: 'org.mozilla.firefox.desktop', name: 'Firefox', file: '/a/firefox.desktop' },
	{ id: 'spotify.desktop', name: 'Spotify', file: '/a/spotify.desktop' },
	{ id: 'code.desktop', name: 'Visual Studio Code', file: '/a/code.desktop' },
	{ id: 'org.gnome.Calculator.desktop', name: 'Calculator', file: '/a/calc.desktop' },
	{ id: 'org.kde.kcalc.desktop', name: 'KCalc', file: '/a/kcalc.desktop' }
];

function fakeDesktop(
	players: Record<string, { identity: string; status: string; title?: string }>
) {
	const calls: string[] = [];
	let volume = 0.4;
	let muted = false;
	const run: Run = async (command, args) => {
		calls.push([command, ...args].join(' '));
		if (command === 'wpctl' && args[0] === 'get-volume') {
			return `Volume: ${volume.toFixed(2)}${muted ? ' [MUTED]' : ''}\n`;
		}
		if (command === 'wpctl' && args[0] === 'set-volume') {
			const value = args.at(-1)!;
			const by = /^(\d+)%([+-])$/.exec(value);
			volume = by ? volume + (by[2] === '+' ? 1 : -1) * (Number(by[1]) / 100) : Number(value);
			return '';
		}
		if (command === 'wpctl' && args[0] === 'set-mute') {
			muted = args.at(-1) === '1';
			return '';
		}
		if (command === 'busctl' && args.includes('list')) {
			return JSON.stringify([
				{ name: ':1.4', connection: ':1.4' },
				{ name: 'org.mpris.MediaPlayer2.vlc', connection: '(activatable)' },
				...Object.keys(players).map((name) => ({ name, connection: ':1.9' }))
			]);
		}
		if (command === 'busctl' && args.includes('get-property')) {
			const [bus, , , prop] = args.slice(args.indexOf('get-property') + 1);
			const p = players[bus!]!;
			if (prop === 'Identity') return JSON.stringify({ type: 's', data: p.identity });
			if (prop === 'PlaybackStatus') return JSON.stringify({ type: 's', data: p.status });
			return JSON.stringify({
				type: 'a{sv}',
				data: p.title
					? {
							'xesam:title': { type: 's', data: p.title },
							'xesam:artist': { type: 'as', data: ['Nina Simone'] }
						}
					: {}
			});
		}
		return '';
	};
	return { run, calls };
}

const tool = (tools: ReturnType<typeof desktopTools>, name: string) =>
	tools.find((t) => t.name === name)!;

describe('apps', () => {
	it('reads the name a launcher shows, and skips entries it hides', () => {
		expect(entryName(entry('Firefox', '\n[Desktop Action new]\nName=New Window\n'))).toBe(
			'Firefox'
		);
		expect(entryName(entry('Helper', 'NoDisplay=true\n'))).toBeNull();
		expect(entryName(entry('Gone', 'Hidden=true\n'))).toBeNull();
		expect(entryName('[Desktop Entry]\nType=Link\nName=Docs\n')).toBeNull();
		expect(entryName('Name=Loose\n')).toBeNull();
	});

	it("lists the apps of every data folder, the user's own first", () => {
		const home = path.join(dir, 'home');
		const system = path.join(dir, 'system');
		write(path.join(system, 'applications', 'firefox.desktop'), entry('Firefox'));
		write(path.join(system, 'applications', 'nvim.desktop'), entry('Neovim'));
		write(path.join(system, 'applications', 'kde', 'dolphin.desktop'), entry('Dolphin'));
		write(path.join(home, 'applications', 'nvim.desktop'), entry('Neovim', 'NoDisplay=true\n'));
		write(path.join(home, 'applications', 'notes.txt'), 'not an app');
		const apps = listApps({ XDG_DATA_HOME: home, XDG_DATA_DIRS: system });
		expect(apps.map((a) => [a.id, a.name])).toEqual([
			['firefox.desktop', 'Firefox'],
			['kde-dolphin.desktop', 'Dolphin']
		]);
	});

	it('finds an app by its name or the last word of its id, and lists the ones a part could be', () => {
		expect(findApp(APPS, 'firefox')).toMatchObject({ name: 'Firefox' });
		expect(findApp(APPS, 'Spotify.')).toMatchObject({ name: 'Spotify' });
		expect(findApp(APPS, 'code')).toMatchObject({ name: 'Visual Studio Code' });
		expect(findApp(APPS, 'spot')).toMatchObject({ name: 'Spotify' });
		expect(findApp(APPS, 'calc')).toHaveLength(2);
		expect(findApp(APPS, 'photoshop')).toEqual([]);
		expect(findApp(APPS, '  ')).toEqual([]);
	});

	it("starts an app in a unit of its own, never in Sail's", () => {
		expect(launchCommand(APPS[0]!, true)).toEqual([
			'uwsm',
			['app', '-t', 'service', '--', 'org.mozilla.firefox.desktop']
		]);
		const [command, args] = launchCommand(APPS[0]!, false);
		expect(command).toBe('systemd-run');
		expect(args).toEqual(
			expect.arrayContaining(['--user', 'ExitType=cgroup', 'gio', 'launch', '/a/firefox.desktop'])
		);
	});
});

describe('the desktop tools', () => {
	const players = {
		'org.mpris.MediaPlayer2.spotify': { identity: 'Spotify', status: 'Paused', title: 'Sinnerman' },
		'org.mpris.MediaPlayer2.firefox.instance_1_9': {
			identity: 'Mozilla Firefox',
			status: 'Playing'
		}
	};

	it('opens an app by name, and says so when the name fits none or several', async () => {
		const { run, calls } = fakeDesktop({});
		const tools = desktopTools(
			run,
			() => APPS,
			() => true
		);
		expect(await tool(tools, 'open_app').call({ name: 'firefox' })).toBe('Opened Firefox.');
		expect(calls).toEqual(['uwsm app -t service -- org.mozilla.firefox.desktop']);
		await expect(tool(tools, 'open_app').call({ name: 'calc' })).rejects.toThrow(
			'More than one app has that name: Calculator, KCalc. Pick one.'
		);
		await expect(tool(tools, 'open_app').call({ name: 'paint' })).rejects.toThrow(
			'No app is called "paint".'
		);
		expect(calls).toHaveLength(1);
	});

	it('pauses what plays, plays the one named, and needs a player', async () => {
		const { run, calls } = fakeDesktop(players);
		const tools = desktopTools(
			run,
			() => APPS,
			() => true
		);
		const media = tool(tools, 'media');
		expect(await media.call({ action: 'pause' })).toBe('Paused Mozilla Firefox.');
		expect(await media.call({ action: 'play', player: 'spotify' })).toBe('Playing Spotify.');
		expect(calls.filter((c) => c.includes(' call '))).toEqual([
			'busctl --user call org.mpris.MediaPlayer2.firefox.instance_1_9 /org/mpris/MediaPlayer2 org.mpris.MediaPlayer2.Player Pause',
			'busctl --user call org.mpris.MediaPlayer2.spotify /org/mpris/MediaPlayer2 org.mpris.MediaPlayer2.Player Play'
		]);
		await expect(media.call({ action: 'shuffle' })).rejects.toThrow(
			'play, pause, next or previous'
		);
		const none = desktopTools(
			fakeDesktop({}).run,
			() => APPS,
			() => true
		);
		await expect(tool(none, 'media').call({ action: 'play' })).rejects.toThrow('open_app');
	});

	it('sets, changes, mutes and unmutes the volume, and reads it back', async () => {
		const { run, calls } = fakeDesktop({});
		const setVolume = tool(
			desktopTools(
				run,
				() => APPS,
				() => true
			),
			'set_volume'
		);
		expect(await setVolume.call({ mute: true })).toBe('The sound is muted, at 40%.');
		expect(await setVolume.call({ level: 30 })).toBe('The volume is 30%.');
		expect(await setVolume.call({ change: -10 })).toBe('The volume is 20%.');
		expect(await setVolume.call({ level: 250 })).toBe('The volume is 100%.');
		await expect(setVolume.call({})).rejects.toThrow('Give a level, a change or mute.');
		expect(calls.filter((c) => c.startsWith('wpctl set'))).toEqual([
			'wpctl set-mute @DEFAULT_AUDIO_SINK@ 1',
			'wpctl set-volume -l 1.0 @DEFAULT_AUDIO_SINK@ 0.30',
			'wpctl set-mute @DEFAULT_AUDIO_SINK@ 0',
			'wpctl set-volume -l 1.0 @DEFAULT_AUDIO_SINK@ 10%-',
			'wpctl set-mute @DEFAULT_AUDIO_SINK@ 0',
			'wpctl set-volume -l 1.0 @DEFAULT_AUDIO_SINK@ 1.00',
			'wpctl set-mute @DEFAULT_AUDIO_SINK@ 0'
		]);
	});

	it('tells how loud it is and what plays, and only reads', async () => {
		const status = tool(
			desktopTools(
				fakeDesktop(players).run,
				() => APPS,
				() => true
			),
			'desktop_status'
		);
		expect(status.annotations).toEqual({ readOnlyHint: true });
		expect(await status.call({})).toBe(
			'The volume is 40%.\nSpotify is paused: Nina Simone - Sinnerman.\nMozilla Firefox is playing.'
		);
		const quiet = tool(
			desktopTools(
				fakeDesktop({}).run,
				() => APPS,
				() => true
			),
			'desktop_status'
		);
		expect(await quiet.call({})).toBe('The volume is 40%.\nNo app plays anything.');
		expect(parseVolume('Volume: 0.35 [MUTED]')).toEqual({ level: 35, muted: true });
	});

	it('asks in the words the user would use, after a web page or an email', () => {
		const q = (tool: string, input: Record<string, unknown>) =>
			describeDesktop(`mcp__lull__${tool}`, input)?.title;
		expect(q('open_app', { name: 'Spotify' })).toBe('Open Spotify');
		expect(q('media', { action: 'next' })).toBe('Skip to the next track');
		expect(q('media', { action: 'previous', player: 'Spotify' })).toBe(
			'Go back a track in Spotify'
		);
		expect(q('media', { action: 'pause', player: 'Spotify' })).toBe('Pause Spotify');
		expect(q('set_volume', { level: 30 })).toBe('Set the volume to 30%');
		expect(q('set_volume', { mute: true })).toBe('Mute the sound');
		expect(describeDesktop('mcp__mail__send', {})).toBeNull();
		for (const name of ['open_app', 'media', 'set_volume']) {
			expect(runsUnasked(`mcp__lull__${name}`)).toBe(true);
		}
		expect(runsUnasked('mcp__lull__desktop_status')).toBe(false);
		expect(readsOutside('mcp__lull__desktop_status')).toBe(true);
		expect(readsOutside('mcp__lull__open_app')).toBe(false);
	});

	it('reaches Claude only when turned on', () => {
		const off = parseConfig({}).config.tools;
		const on = parseConfig({ tools: { desktop: true } }).config.tools;
		expect(mcpConfig(off, '/run/x/daemon.sock').mcpServers.lull?.env.LULL_DESKTOP).toBeUndefined();
		expect(allowedTools(off)).not.toContain('mcp__lull__desktop_status');
		expect(allowedTools(on)).toContain('mcp__lull__desktop_status');
		expect(mcpConfig(on, '/run/x/daemon.sock').mcpServers.lull?.env.LULL_DESKTOP).toBe('1');
		const options = { command: 'claude', model: 'sonnet', tools: [] };
		const request = { prompt: 'p', instructions: 'i', cwd: '/tmp', resume: null };
		const mcp = { file: 'f', allowed: allowedTools(on), files: [], t3: false, desktop: true };
		const prompt = claudeArgs(options, request, mcp);
		expect(prompt[prompt.indexOf('--append-system-prompt') + 1]).toMatch(/open_app .*set_volume/);
	});
});
