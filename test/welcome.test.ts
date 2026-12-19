import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/core/config.ts';
import {
	INSTRUCTIONS,
	instructionsFor,
	isWelcomeRequest,
	welcomeRequest
} from '../src/core/prompts.ts';
import { readsOutside, runsUnasked } from '../src/core/tools.ts';
import {
	describeWelcome,
	firstStart,
	hasDefaultRoute,
	userIsThere,
	welcomeTool
} from '../src/engine/welcome.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-welcome-'));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const ITEMS = ['The weather today in Antwerp', 'Unread emails that need an answer'];

describe('the welcome', () => {
	it('is in the instructions for a question, and only once it holds something', () => {
		expect(instructionsFor('ask', ['Sail'], [])).toBe(INSTRUCTIONS.ask);
		expect(instructionsFor('idea', ['Sail'], ITEMS)).toBe(INSTRUCTIONS.idea);
		expect(instructionsFor('ask', ['Sail'], ITEMS)).toContain(`(1) ${ITEMS[0]} (2) ${ITEMS[1]}`);
	});

	it('tells Claude the time, which it does not know', () => {
		const request = welcomeRequest(new Date(2026, 11, 19, 8, 5));
		expect(request).toBe('It is 08:05. Welcome me.');
		expect(isWelcomeRequest(request)).toBe(true);
		expect(isWelcomeRequest('Hey Sail, welcome me.')).toBe(false);
	});

	it('refuses a list that would not fit in the instructions', () => {
		const parse = (items: unknown[]) => parseConfig({ welcome: { items } });
		expect(parse(ITEMS)).toMatchObject({ problems: [], config: { welcome: { items: ITEMS } } });
		for (const bad of [[''], [3], ['x'.repeat(301)], Array(13).fill('The news')]) {
			expect(parse(bad)).toMatchObject({ config: { welcome: { items: [] } } });
			expect(parse(bad).problems).toHaveLength(1);
		}
	});
});

describe('when the welcome is said', () => {
	it('is once for each start of the computer, also when the daemon restarts', () => {
		const file = path.join(dir, 'state', 'boot');
		expect(firstStart(file, 'boot-1\n')).toBe(true);
		expect(firstStart(file, 'boot-1\n')).toBe(false);
		expect(firstStart(file, 'boot-2\n')).toBe(true);
		expect(firstStart(path.join(dir, 'none'), '')).toBe(false);
	});

	it('waits for a way out to the internet', () => {
		const head = 'Iface\tDestination\tGateway \tFlags\n';
		const lan = 'enp38s0\t0080A8C0\t00000000\t0001\n';
		const zeros = '0'.repeat(32);
		const lo = `${zeros} 00 ${zeros} 00 ${zeros} ffffffff 00000001 00000000 00200200       lo\n`;
		expect(hasDefaultRoute(head + lan, lo)).toBe(false);
		expect(hasDefaultRoute(`${head}enp38s0\t00000000\t0180A8C0\t0003\n${lan}`, lo)).toBe(true);
		expect(hasDefaultRoute(head, lo + lo.replace('      lo', '   wlan0'))).toBe(true);
	});

	it('waits for the login when systemd started the daemon before it', async () => {
		const online = hasDefaultRoute(fs.readFileSync('/proc/net/route', 'utf8'), '');
		expect(await userIsThere(async () => 'lingering\n')).toBe(false);
		expect(await userIsThere(async () => 'active\n')).toBe(online);
		expect(await userIsThere(() => Promise.reject(new Error('no loginctl')))).toBe(online);
	});
});

describe('set_welcome', () => {
	const NAME = 'mcp__lull__set_welcome';

	it('saves the whole list, or turns the welcome off and keeps it', async () => {
		const patches: object[] = [];
		const tool = welcomeTool(async (patch) => void patches.push(patch));
		expect(await tool.call({ items: ITEMS })).toContain(`(1) ${ITEMS[0]} (2) ${ITEMS[1]}`);
		await tool.call({ enabled: false });
		expect(patches).toEqual([
			{ welcome: { enabled: true, items: ITEMS } },
			{ welcome: { enabled: false } }
		]);
		await expect(tool.call({ items: 'the weather' })).rejects.toThrow('Give items or enabled.');
	});

	it('runs at once on a clear order, and shows the list when it has to ask', () => {
		expect(runsUnasked(NAME)).toBe(true);
		expect(readsOutside(NAME)).toBe(false);
		expect(describeWelcome(NAME, { items: ITEMS })).toEqual({
			title: 'Change your welcome',
			detail: ITEMS.join('\n')
		});
		expect(describeWelcome(NAME, { enabled: false })?.title).toBe('Turn off your welcome');
		expect(describeWelcome('mcp__lull__media', {})).toBeNull();
	});
});
