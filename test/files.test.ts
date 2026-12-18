import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, hearsDutch, parseConfig } from '../src/core/config.ts';
import type { Turn } from '../src/core/types.ts';
import { readConfig, writeConfig } from '../src/engine/config-file.ts';
import { createHistory } from '../src/engine/history.ts';
import { createNotes } from '../src/engine/notes.ts';

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-test-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const turn = (patch: Partial<Turn>): Turn => ({
	id: 't1',
	conversationId: 'c1',
	route: 'idea',
	provider: 'claude',
	heard: 'hey I got an idea a lamp that dims when the kids sleep',
	request: 'Hey, I got an idea: a lamp that dims when the kids sleep.',
	reply: '# Sleepy lamp\n\nA lamp that dims when the kids fall asleep.\n\n- How does it know?',
	status: 'done',
	error: null,
	startedAt: Date.UTC(2026, 11, 12, 16, 30),
	endedAt: Date.UTC(2026, 11, 12, 16, 30, 4),
	typed: false,
	...patch
});

describe('idea notes', () => {
	it('writes Markdown with frontmatter, and a follow-up rewrites the same note', () => {
		const notes = createNotes(() => dir);
		const file = notes.save(turn({}))!;
		expect(path.basename(file)).toMatch(/^2026-12-12 \d{4} Sleepy lamp\.md$/);
		const first = fs.readFileSync(file, 'utf8');
		expect(first).toMatch(/^---\ncreated: 2026-12-12T/);
		expect(first).toContain(
			'heard:\n  - "Hey, I got an idea: a lamp that dims when the kids sleep."'
		);
		expect(first).toContain('# Sleepy lamp');

		const again = notes.save(
			turn({
				id: 't2',
				request: 'and it plays rain sounds',
				reply: '# Sleepy lamp\n\nNow with rain.'
			})
		);
		expect(again).toBe(file);
		expect(fs.readdirSync(dir)).toHaveLength(1);
		expect(fs.readFileSync(file, 'utf8')).toContain('  - "and it plays rain sounds"');
	});

	it('keeps the words when the provider failed, and skips questions', () => {
		const notes = createNotes(() => dir);
		const file = notes.save(
			turn({ status: 'failed', reply: '', error: { code: 'limit', message: 'x' } })
		)!;
		const text = fs.readFileSync(file, 'utf8');
		expect(text).toContain('error: "limit"');
		expect(text).toContain('a lamp that dims when the kids sleep');
		expect(notes.save(turn({ route: 'ask', conversationId: 'c2' }))).toBeNull();
		expect(notes.save(turn({ status: 'cancelled', conversationId: 'c3' }))).toBeNull();
	});

	it('makes a safe file name out of any title', () => {
		const notes = createNotes(() => dir);
		const file = notes.save(turn({ reply: '# a/b: "c" <d>?\n\ntext' }))!;
		expect(path.dirname(file)).toBe(dir);
		expect(path.basename(file)).toMatch(/^2026-12-12 \d{4} a b c d\.md$/);
	});
});

describe('history', () => {
	it('keeps the newest turns and trims the file', () => {
		const file = path.join(dir, 'history.jsonl');
		const history = createHistory(file, () => 5);
		for (let i = 0; i < 12; i++) history.add({ ...turn({ id: `t${i}` }), note: null });
		expect(history.list(100).map((t) => t.id)).toEqual(['t7', 't8', 't9', 't10', 't11']);
		const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
		expect(lines.length).toBeLessThanOrEqual(6);
		expect(
			createHistory(file, () => 5)
				.list(2)
				.map((t) => t.id)
		).toEqual(['t10', 't11']);
		expect(fs.statSync(file).mode & 0o777).toBe(0o600);
	});

	it('writes nothing when the size is 0', () => {
		const file = path.join(dir, 'history.jsonl');
		createHistory(file, () => 0).add({ ...turn({}), note: null });
		expect(fs.existsSync(file)).toBe(false);
	});
});

describe('config', () => {
	it('hears Dutch with Parakeet or whisper.cpp, not with Moonshine', () => {
		expect(hearsDutch(DEFAULT_CONFIG.listen)).toBe(false);
		expect(hearsDutch({ engine: 'parakeet-v3', threads: 1 })).toBe(true);
		expect(hearsDutch(parseConfig({ listen: { engine: 'whisper.cpp' } }).config.listen)).toBe(true);
		expect(parseConfig({ listen: { engine: 'parakeet-v3' } }).config.listen).toEqual({
			engine: 'parakeet-v3',
			threads: 2
		});
		expect(parseConfig({ listen: { engine: 'parakeet-v3', threads: 1 } }).config.listen).toEqual({
			engine: 'parakeet-v3',
			threads: 1
		});
	});

	it('takes names of up to 40 characters', () => {
		expect(parseConfig({ wakeWords: ['sail', 'hey mister AI'] }).problems).toEqual([]);
		for (const wakeWords of [['x'.repeat(41)], ['sail', '?!'], ['sail', 3]]) {
			const { config, problems } = parseConfig({ wakeWords });
			expect(problems).toEqual(['wakeWords: every entry must be a name of at most 40 characters']);
			expect(config.wakeWords).toEqual(['sail']);
		}
	});

	it('takes a speed between 0.85 and 1.3', () => {
		expect(parseConfig({ speak: { speed: 1.3 } })).toMatchObject({
			config: { speak: { speed: 1.3 } },
			problems: []
		});
		for (const speed of [0.7, 1.5, 0]) {
			const { config, problems } = parseConfig({ speak: { speed } });
			expect(problems).toEqual([`speak.speed: ${speed} is not between 0.85 and 1.3`]);
			expect(config.speak.speed).toBe(1);
		}
	});

	it('takes the names of output devices, each once', () => {
		const usb = 'alsa_output.usb-Generic_USB_Audio-00.analog-stereo';
		const speaker = 'bluez_output.00_00_00_00_00_00.1';
		expect(parseConfig({ speakers: [usb, speaker, usb] })).toMatchObject({
			config: { speakers: [usb, speaker] },
			problems: []
		});
		for (const speakers of [[''], [usb, 3]]) {
			const { config, problems } = parseConfig({ speakers });
			expect(problems).toEqual(['speakers: every entry must be the name of an output device']);
			expect(config.speakers).toEqual([]);
		}
		const file = path.join(dir, 'config.json');
		writeConfig({ speakers: [usb, speaker] }, file);
		writeConfig({ speakers: [speaker] }, file);
		expect(readConfig(file).config.speakers).toEqual([speaker]);
	});

	it('uses the defaults and reports what it does not understand', () => {
		expect(parseConfig({})).toEqual({ config: DEFAULT_CONFIG, problems: [] });
		const { config, problems } = parseConfig({ provider: 'gemini', sounds: 'yes', colour: 'red' });
		expect(config.provider).toBe('claude');
		expect(config.sounds).toBe(true);
		expect(problems).toHaveLength(3);
	});

	it('reads whisper.cpp settings for requests', () => {
		const { config, problems } = parseConfig({
			request: { engine: 'whisper.cpp', model: 'whisper-small', language: 'nl' }
		});
		expect(problems).toEqual([]);
		expect(config.request).toEqual({
			engine: 'whisper.cpp',
			server: 'whisper-server',
			model: 'whisper-small',
			language: 'nl',
			threads: 4
		});
	});

	it('writes only what changed and refuses settings that do not parse', () => {
		const file = path.join(dir, 'config.json');
		writeConfig({ provider: 'codex', timing: { followUpMs: 0 } }, file);
		expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
			provider: 'codex',
			timing: { followUpMs: 0 }
		});
		expect(readConfig(file).config.timing.endSilenceMs).toBe(DEFAULT_CONFIG.timing.endSilenceMs);
		expect(() => writeConfig({ provider: 'gemini' }, file)).toThrow(/provider/);
		expect(readConfig(file).config.provider).toBe('codex');
	});
});
