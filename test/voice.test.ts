import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/core/config.ts';
import { createVoice, PAUSE_S, type Engine, type Voice } from '../src/engine/voice.ts';

// A stand-in model makes each sentence half a second of one level, 0.1 for the first, 0.2 for
// the second, at 1000 samples a second. A stand-in player keeps what it was sent and plays it
// in real time, as pw-play does.
const RATE = 1000;
const SENTENCE = 500;
const PLAYER = `const fs = require('node:fs');
const out = process.argv[2] + '/' + process.pid + '.raw';
let first = 0, bytes = 0;
process.stdin.on('data', (d) => { first ||= Date.now(); bytes += d.length; fs.appendFileSync(out, d); });
process.stdin.on('end', () => setTimeout(() => process.exit(0), first + (bytes / 4 / ${RATE}) * 1000 - Date.now()));
`;

let dir: string;
let voice: Voice;
let made: string[] = [];
const engine: Engine = {
	sampleRate: RATE,
	generateAsync: async ({ text }) => {
		made.push(text.replace(/\W/g, ''));
		const level = { One: 0.1, Two: 0.2, Three: 0.3 }[text.replace(/\W/g, '')] ?? 0.9;
		return { samples: new Float32Array(SENTENCE).fill(level), sampleRate: RATE };
	}
} as Engine;
const streams = () =>
	fs
		.readdirSync(dir)
		.filter((f) => f.endsWith('.raw'))
		.map((f) => path.join(dir, f))
		.sort((a, b) => fs.statSync(a).birthtimeMs - fs.statSync(b).birthtimeMs)
		.map((f) => {
			const b = fs.readFileSync(f);
			return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
		});
const levels = (s: Float32Array) =>
	[...s].map((x) => Math.round(x * 10)).filter((x, i, all) => x && x !== all[i - 1]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
	made = [];
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-voice-'));
	fs.writeFileSync(path.join(dir, 'player.js'), PLAYER);
	voice = createVoice(
		() => DEFAULT_CONFIG.speak,
		{ kind: 'speakers', speakers: () => [] },
		60_000,
		{
			engine,
			player: () => [process.execPath, [path.join(dir, 'player.js'), dir]],
			outputs: async () => ({ targets: [null], heard: [] })
		}
	);
});
afterEach(() => {
	voice.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('the voice', () => {
	it('says sentences made ahead without making them again', async () => {
		voice.prepare('One. Two.', 'en');
		await sleep(50);
		expect(made).toEqual(['One', 'Two']);
		const talk = voice.talk(new AbortController().signal);
		talk.script.add('One. Two. Three.', 'en');
		talk.script.end();
		await talk.done;
		expect(made).toEqual(['One', 'Two', 'Three']);
		expect(levels(streams()[0]!)).toEqual([1, 2, 3]);
	});

	it('plays every sentence with a pause between them', async () => {
		const talk = voice.talk(new AbortController().signal);
		talk.script.add('One. Two.', 'en');
		talk.script.end();
		await talk.done;
		expect(await talk.echo).toBe(false);
		const [only, ...more] = streams();
		expect(more).toEqual([]);
		expect(levels(only!)).toEqual([1, 2]);
		expect(only!.length).toBe(2 * SENTENCE + PAUSE_S * RATE);
	});

	it('goes quiet on pause, and says the sentence it cut off again on resume', async () => {
		const talk = voice.talk(new AbortController().signal);
		talk.script.add('One. Two. Three.', 'en');
		talk.script.end();
		// The second sentence starts 1.1 s in.
		await sleep(1500);
		talk.pause();
		await sleep(300);
		expect(streams()).toHaveLength(1);
		talk.resume();
		await talk.done;
		const [, again] = streams();
		expect(levels(again!)).toEqual([2, 3]);
	});

	it('does not end while paused, and stops at once when aborted', async () => {
		const stop = new AbortController();
		const talk = voice.talk(stop.signal);
		talk.pause();
		talk.script.add('One.', 'en');
		talk.script.end();
		let ended = false;
		void talk.done.then(() => (ended = true));
		await sleep(800);
		expect(ended).toBe(false);
		stop.abort();
		await talk.done;
		expect(streams()).toEqual([]);
	});
});
