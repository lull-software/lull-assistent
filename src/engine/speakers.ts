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

/** Form factors of devices worn on the head: the microphone does not hear what they play. */
const WORN = ['headphone', 'headset', 'hands-free', 'handset'];

interface Sink extends Speaker {
	worn: boolean;
}

export function parseSinks(dump: unknown): Speaker[] {
	return readSinks(dump).map(({ worn, ...speaker }) => speaker);
}

function readSinks(dump: unknown): Sink[] {
	if (!Array.isArray(dump)) return [];
	const objects = dump as PwObject[];
	const devices = new Map<unknown, Record<string, unknown>>();
	for (const o of objects) {
		const p = o?.type === 'PipeWire:Interface:Device' ? o.info?.props : undefined;
		if (p) devices.set((o as { id?: unknown }).id, p);
	}
	const defaults = objects.find(
		(o) => o?.type === 'PipeWire:Interface:Metadata' && o.props?.['metadata.name'] === 'default'
	);
	const value = defaults?.metadata?.find((m) => m?.key === 'default.audio.sink')?.value;
	const fallback = (value as { name?: string } | undefined)?.name;
	const speakers: Sink[] = [];
	for (const o of objects) {
		const p = o?.type === 'PipeWire:Interface:Node' ? o.info?.props : undefined;
		const name = p?.['node.name'];
		if (!p || typeof name !== 'string' || !SINKS.includes(p['media.class'] as string)) continue;
		const label = [p['node.description'], p['node.nick']].find(
			(d): d is string => typeof d === 'string' && d !== ''
		);
		const device = devices.get(p['device.id']) ?? p;
		const form = String(device['device.form-factor'] ?? '');
		const icon = String(device['device.icon-name'] ?? '');
		speakers.push({
			name,
			description: label ?? name,
			default: name === fallback,
			connected: true,
			worn: WORN.includes(form) || /headset|headphone/.test(icon)
		});
	}
	return speakers;
}

/** The output devices connected now. Fails without PipeWire. */
export async function listSpeakers(): Promise<Speaker[]> {
	return (await dumpSinks()).map(({ worn, ...speaker }) => speaker);
}

function dumpSinks(): Promise<Sink[]> {
	if (!onPath('pw-dump')) return Promise.reject(new Error('Sail needs PipeWire (pw-dump).'));
	return new Promise((resolve, reject) => {
		execFile(
			'pw-dump',
			['--no-colors'],
			{ timeout: 3000, maxBuffer: 64 * 2 ** 20 },
			(error, stdout) => {
				if (error) return reject(new Error(`pw-dump failed: ${error.message}`));
				try {
					resolve(readSinks(JSON.parse(stdout)));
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

export interface Outputs {
	targets: (string | null)[];
	headphones: boolean;
}

/** As playOn, and whether the microphone can hear it. Without PipeWire's answer, it can. */
export async function findOutputs(picked: string[]): Promise<Outputs> {
	const sinks = await dumpSinks().catch(() => null);
	if (!sinks) return { targets: [null], headphones: false };
	const here = picked.filter((name) => sinks.some((s) => s.name === name));
	const playing = here.length
		? sinks.filter((s) => here.includes(s.name))
		: sinks.filter((s) => s.default);
	return {
		targets: here.length ? here : [null],
		headphones: playing.length > 0 && playing.every((s) => s.worn)
	};
}
