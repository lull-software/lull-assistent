import { execFile } from 'node:child_process';
import type { Speaker } from '../core/protocol.ts';
import { ECHO_REFERENCE } from './echo.ts';
import { onPath } from './proc.ts';

// The output devices come from PipeWire before each sound, so a speaker that was just switched on
// or off counts at once.

const SINKS = ['Audio/Sink', 'Audio/Duplex'];

interface PwObject {
	id?: unknown;
	type?: string;
	props?: Record<string, unknown>;
	info?: { props?: Record<string, unknown>; [key: string]: unknown } | null;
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
		if (p) devices.set(o.id, p);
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
	return parseSinks(await pwDump());
}

function pwDump(): Promise<unknown> {
	if (!onPath('pw-dump')) return Promise.reject(new Error('Sail needs PipeWire (pw-dump).'));
	return new Promise((resolve, reject) => {
		execFile(
			'pw-dump',
			['--no-colors'],
			{ timeout: 3000, maxBuffer: 64 * 2 ** 20 },
			(error, stdout) => {
				if (error) return reject(new Error(`pw-dump failed: ${error.message}`));
				try {
					resolve(JSON.parse(stdout));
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
	/** The outputs the microphone hears: not worn, and not the one Sail removes the echo of. */
	heard: string[];
}

/** As playOn, and what the microphone hears of it. Without PipeWire's answer, all of it. */
export async function findOutputs(picked: string[]): Promise<Outputs> {
	const dump = await pwDump().catch(() => null);
	return dump ? readOutputs(dump, picked) : { targets: [null], heard: ['default'] };
}

export function readOutputs(dump: unknown, picked: string[]): Outputs {
	const sinks = readSinks(dump);
	const here = picked.filter((name) => sinks.some((s) => s.name === name));
	const playing = here.length
		? sinks.filter((s) => here.includes(s.name))
		: sinks.filter((s) => s.default);
	const cancelled = linkedInto(dump as PwObject[], ECHO_REFERENCE);
	return {
		targets: here.length ? here : [null],
		heard: (playing.length ? playing : [{ name: 'default', worn: false }])
			.filter((s) => !s.worn && s.name !== cancelled)
			.map((s) => s.name)
	};
}

function linkedInto(objects: PwObject[], name: string): string | null {
	const nodes = new Map<unknown, unknown>();
	for (const o of objects) {
		if (o?.type === 'PipeWire:Interface:Node') nodes.set(o.id, o.info?.props?.['node.name']);
	}
	const into = [...nodes].find(([, n]) => n === name)?.[0];
	if (into === undefined) return null;
	const link = objects.find(
		(o) => o?.type === 'PipeWire:Interface:Link' && o.info?.['input-node-id'] === into
	);
	const from = nodes.get(link?.info?.['output-node-id']);
	return typeof from === 'string' ? from : null;
}

/**
 * The output to remove the echo of: the first picked one the microphone can hear, or the default
 * when none is picked. Null when it hears none: a canceller fed headphones mutes the user.
 */
export async function echoOutput(picked: string[]): Promise<string | null> {
	const sinks = readSinks(await pwDump());
	if (!picked.length) return sinks.find((s) => s.default && !s.worn)?.name ?? null;
	return picked.find((name) => sinks.some((s) => s.name === name && !s.worn)) ?? null;
}
