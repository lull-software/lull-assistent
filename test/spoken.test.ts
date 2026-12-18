import { describe, expect, it } from 'vitest';
import { isHush, wakeWords } from '../src/core/phrases.ts';
import {
	languageOf,
	plainSpeech,
	readable,
	sentences,
	speakable,
	quietReply,
	spokenAnswer
} from '../src/core/spoken.ts';
import type { Turn } from '../src/core/types.ts';

const turn = (reply: string, patch: Partial<Turn> = {}): Turn => ({
	id: 't',
	conversationId: 'c',
	route: 'ask',
	provider: 'claude',
	heard: 'hey sail',
	request: 'hey sail',
	reply,
	status: 'done',
	error: null,
	startedAt: 0,
	endedAt: 1,
	typed: false,
	...patch
});

describe('what Sail says aloud', () => {
	it('reads Markdown as plain sentences, without addresses, code or tags', () => {
		const reply = [
			'## Tokyo time',
			'It is **twenty past nine** in [Tokyo](https://example.com/tokyo).',
			'- Shops open at ten',
			'- Trains run until midnight!',
			'```sh',
			'date --utc',
			'```',
			'Run `date` to check <laugh> or see https://example.com 🙂'
		].join('\n');
		expect(plainSpeech(reply)).toBe(
			'Tokyo time. It is twenty past nine in Tokyo. Shops open at ten. ' +
				'Trains run until midnight! Run date to check or see'
		);
	});

	it('splits sentences but keeps decimals whole', () => {
		expect(sentences('It is 12.5 degrees. Take a coat! Okay?')).toEqual([
			'It is 12.5 degrees.',
			'Take a coat!',
			'Okay?'
		]);
	});

	it('tells Dutch from English by their common words', () => {
		expect(languageOf('Morgen wordt het zeven graden, dus neem een jas mee.')).toBe('nl');
		expect(languageOf('Tomorrow it will be seven degrees, so take a coat.')).toBe('en');
		expect(languageOf('Canberra.', 'nl')).toBe('nl');
	});

	it('cuts a long answer at a sentence and says where the rest is', () => {
		const long = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i + 1}.`);
		const said = spokenAnswer(turn(long.join(' ')));
		expect(said.length).toBeLessThan(800);
		expect(said).toMatch(/number \d+\. The rest is on screen\.$/);
		const lang = spokenAnswer(turn(long.map(() => 'Dit is een zin over het weer.').join(' ')));
		expect(lang).toMatch(/De rest staat op het scherm\.$/);
	});

	it('does not read an idea back', () => {
		expect(spokenAnswer(turn('# Dimming lamp\n\nA lamp.', { route: 'idea' }))).toBe('');
	});

	it('knows a reply to an order carried out by its mark', () => {
		expect(quietReply('✓ Started a thread.')).toBe('Started a thread.');
		expect(quietReply(' ✔️ Done.')).toBe('Done.');
		expect(quietReply('Started a thread. ✓')).toBe(null);
		expect(quietReply('I could not start the thread.')).toBe(null);
	});

	it('reads a streaming answer one whole sentence at a time', () => {
		expect(readable('It is 12.', false)).toEqual([]);
		expect(readable('It is 12.5 degrees. Take', false)).toEqual(['It is 12.5 degrees.']);
		expect(readable('It is 12.5 degrees. Take a coat!', false)).toEqual(['It is 12.5 degrees.']);
		expect(readable('It is 12.5 degrees. Take a coat!', true)).toEqual([
			'It is 12.5 degrees.',
			'Take a coat!'
		]);
	});

	it('never takes back a sentence it gave out while the answer streamed', () => {
		const answers = [
			'## Tokyo time\nIt is **twenty past nine** in [Mr. Sato](https://example.com/a.b). ' +
				'Shops open at 10.30. See `date --utc` or <laugh> https://example.com. Bye!',
			'Here is the plan:\n1. Buy milk.\n2. Call Bob, e.g. after 5 p.m.\n\n```sh\necho "a. b."\n```\nDone.',
			'| Day | Temp |\n|---|---|\n| Mon. | 12. |\n\nIt is cold. Wear a coat.',
			Array.from({ length: 30 }, (_, i) => `This is sentence number ${i + 1}.`).join(' ')
		];
		for (const answer of answers) {
			const final = readable(answer, true);
			for (let end = 0; end <= answer.length; end++) {
				const early = readable(answer.slice(0, end), false);
				expect(final.slice(0, early.length), answer.slice(0, end)).toEqual(early);
			}
		}
	});

	it('reads the sentence around a draft and never the draft, also while it streams', () => {
		const answer =
			"Here's a short email for Sam.\n\n```\nHi Sam,\n\nI'll be ten minutes late. Start without me." +
			'\n\nThanks,\nAlex\n```\n\nWant it shorter?';
		expect(readable(answer, true)).toEqual(["Here's a short email for Sam.", 'Want it shorter?']);
		for (let end = 0; end <= answer.length; end++) {
			const early = readable(answer.slice(0, end), false).join(' ');
			expect(early, answer.slice(0, end)).not.toMatch(/Sam,|late|without|Thanks|Alex/);
		}
	});

	it('says nothing when the answer is only code', () => {
		expect(spokenAnswer(turn('```js\nconsole.log(1)\n```'))).toBe('');
	});

	it('writes numbers the way the voice reads them right', () => {
		expect(speakable('About 384,400 kilometres, or 1250 laps.', 'en')).toBe(
			'About three hundred eighty-four thousand four hundred kilometres, or one thousand two hundred fifty laps.'
		);
		expect(speakable('It costs $12.50 and landed on July 20, 1969.', 'en')).toBe(
			'It costs 12 point 50 dollars and landed on July 20, 1969.'
		);
		expect(speakable('De maan staat 384.400 kilometer weg en dat kost €12,50.', 'nl')).toBe(
			'De maan staat 384 duizend 400 kilometer weg en dat kost 12 komma 50 euro.'
		);
		expect(speakable('Er wonen 17.900.000 mensen, in 2026.', 'nl')).toBe(
			'Er wonen 17 miljoen 900 duizend mensen, in 2026.'
		);
		expect(speakable('Call 0612345678 at 9:20 for $1.5 billion.', 'en')).toBe(
			'Call 0 6 1 2 3 4 5 6 7 8 at 9:20 for 1 point 5 billion dollars.'
		);
	});
});

describe('stopping Sail while it talks', () => {
	const wake = wakeWords(['sail', 'Jarvis']);

	it('stops on a plain "stop", in English or Dutch, with or without the name', () => {
		for (const said of [
			'Stop.',
			'Sail, stop!',
			'Hey Sail, be quiet.',
			'hou op',
			'Sale stop maar',
			'Jarvis, stop'
		]) {
			expect(isHush(said, wake), said).toBe(true);
		}
	});

	it('stops when the name and "stop" end what the microphone heard over the answer', () => {
		expect(isHush('it is twelve degrees with a light breeze Sail stop', wake)).toBe(true);
	});

	it('does not stop for its own words that contain "stop"', () => {
		for (const said of [
			'The bus leaves from the next stop.',
			'Stop the timer first, then start a new one.',
			'It is time to stop.'
		]) {
			expect(isHush(said, wake), said).toBe(false);
		}
	});
});
