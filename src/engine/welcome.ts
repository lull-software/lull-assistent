import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callDaemon } from '../client.ts';
import { welcomeNote } from '../core/prompts.ts';
import { LULL_SERVER } from '../core/tools.ts';
import { runCommand, type Run } from './desktop.ts';
import type { Tool } from './mcp.ts';

const read = (file: string) => {
	try {
		return fs.readFileSync(file, 'utf8');
	} catch {
		return '';
	}
};

/** True once after each start of the computer, so a daemon that restarts does not welcome again. */
export function firstStart(file: string, boot = read('/proc/sys/kernel/random/boot_id')): boolean {
	if (!boot || read(file) === boot) return false;
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.writeFileSync(file, boot, { mode: 0o600 });
	return true;
}

export function hasDefaultRoute(v4: string, v6: string): boolean {
	// The kernel lists an unreachable default route on lo when there is no IPv6.
	return (
		/^\S+\t0{8}\t/m.test(v4) ||
		v6.split('\n').some((line) => /^0{32} 00 /.test(line) && !/\slo$/.test(line))
	);
}

/**
 * The computer is online and the user is logged in. With lingering on, systemd starts the daemon
 * before anyone logs in. Asks the kernel and systemd, and sends nothing over the network.
 */
export async function userIsThere(run: Run = runCommand): Promise<boolean> {
	if (!hasDefaultRoute(read('/proc/net/route'), read('/proc/net/ipv6_route'))) return false;
	const { uid } = os.userInfo();
	const state = await run('loginctl', [
		'show-user',
		String(uid),
		'--property=State',
		'--value'
	]).catch(() => 'active');
	return state.trim() === 'active';
}

const strings = (v: unknown): string[] | null =>
	Array.isArray(v) && v.every((i) => typeof i === 'string') ? v : null;

export function describeWelcome(
	name: string,
	input: Record<string, unknown>
): { title: string; detail: string } | null {
	if (name !== `mcp__${LULL_SERVER}__set_welcome`) return null;
	if (input.enabled === false) return { title: 'Turn off your welcome', detail: '' };
	return { title: 'Change your welcome', detail: (strings(input.items) ?? []).join('\n') };
}

type Configure = (patch: Record<string, unknown>) => Promise<unknown>;

export function welcomeTool(
	configure: Configure = (patch) => callDaemon('configure', { patch })
): Tool {
	return {
		name: 'set_welcome',
		description:
			'Saves what Sail tells the user when the computer starts. The user may be asked first.',
		inputSchema: {
			type: 'object',
			properties: {
				items: {
					type: 'array',
					items: { type: 'string', maxLength: 300 },
					maxItems: 12,
					description:
						'The whole list, in the order to tell it and in the language of the user. Each is ' +
						'one thing with every detail needed to look it up later, such as "The weather ' +
						'today in Antwerp" or "Unread emails from today that need an answer".'
				},
				enabled: { type: 'boolean', description: 'false turns the welcome off and keeps the list.' }
			}
		},
		async call(args) {
			const items = strings(args.items);
			if (!items && typeof args.enabled !== 'boolean') throw new Error('Give items or enabled.');
			const enabled = args.enabled !== false;
			await configure({ welcome: { enabled, ...(items ? { items } : {}) } });
			if (!enabled) return 'The welcome is off.';
			// A conversation keeps the instructions it started with, so the new ones come from here.
			return items?.length
				? `Saved, for later: look nothing up now. ${welcomeNote(items)}`
				: 'Saved.';
		}
	};
}
