import { execFile } from 'node:child_process';
import type { Speaker } from '../core/protocol.ts';
import { onPath } from './proc.ts';

// The output devices come from PipeWire before each sound, so a speaker that was just switched on
// or off counts at once.

const SINKS = ['Audio/Sink', 'Audio/Duplex'];

interface PwObject {
	type?: string;
	props?: Record<string, unknown>;
	info?: { props?: Record<string, unknown> } | null;
	metadata?: { key?: string; value?: unknown }[];
}

export function parseSinks(dump: unknown): Speaker[] {
	if (!Array.isArray(dump)) return [];
	const objects = dump as PwObject[];
	const defaults = objects.find(
		(o) => o?.type === 'PipeWire:Interface:Metadata' && o.props?.['metadata.name'] === 'default'
	);
	const value = defaults?.metadata?.find((m) => m?.key === 'default.audio.sink')?.value;
	const fallback = (value as { name?: string } | undefined)?.name;
	const speakers: Speaker[] = [];
	for (const o of objects) {
		const p = o?.type === 'PipeWire:Interface:Node' ? o.info?.props : undefined;
		const name = p?.['node.name'];
		if (!p || typeof name !== 'string' || !SINKS.includes(p['media.class'] as string)) continue;
		const label = [p['node.description'], p['node.nick']].find(
			(d): d is string => typeof d === 'string' && d !== ''
		);
		speakers.push({
			name,
			description: label ?? name,
			default: name === fallback,
			connected: true
		});
	}
	return speakers;
}

/** The output devices connected now. Fails without PipeWire. */
export function listSpeakers(): Promise<Speaker[]> {
	if (!onPath('pw-dump')) return Promise.reject(new Error('Sail needs PipeWire (pw-dump).'));
	return new Promise((resolve, reject) => {
		execFile(
			'pw-dump',
			['--no-colors'],
			{ timeout: 3000, maxBuffer: 64 * 2 ** 20 },
			(error, stdout) => {
				if (error) return reject(new Error(`pw-dump failed: ${error.message}`));
				try {
					resolve(parseSinks(JSON.parse(stdout)));
				} catch (e) {
					reject(e as Error);
				}
			}
		);
	});
}

/**
 * Lists the connected devices and the picked ones that are not. A device that was switched off
 * keeps the name it had while the daemon saw it.
 */
export function createSpeakerList(): (picked: string[]) => Promise<Speaker[]> {
	const seen = new Map<string, string>();
	return async (picked) => {
		const connected = await listSpeakers();
		for (const s of connected) seen.set(s.name, s.description);
		const gone = picked
			.filter((name) => !connected.some((s) => s.name === name))
			.map((name) => ({
				name,
				description: seen.get(name) ?? name,
				default: false,
				connected: false
			}));
		return [...connected, ...gone].sort((a, b) => a.description.localeCompare(b.description));
	};
}

/**
 * Where to play now: each picked device that is connected, or the default output (null) when
 * none is or PipeWire cannot tell.
 */
export async function playOn(picked: string[]): Promise<(string | null)[]> {
	if (!picked.length) return [null];
	const connected = await listSpeakers().catch(() => []);
	const here = picked.filter((name) => connected.some((s) => s.name === name));
	return here.length ? here : [null];
}
