import { describe, expect, it } from 'vitest';
import { modelMessages, NONE, parseModelReply, ruleGate } from '../src/core/gate.ts';
import {
	displayName,
	endsWithSendPhrase,
	isCancel,
	isCloser,
	isNo,
	isYes,
	spokenNames,
	wakeWords
} from '../src/core/phrases.ts';
import { INSTRUCTIONS, instructionsFor } from '../src/core/prompts.ts';

const lull = wakeWords(['lull']);

describe('the rules in front of the local model', () => {
	it('hears the wake word, also as the speech model misspells it', () => {
		expect(ruleGate('Hey Lull, what is the capital of Australia?', lull, true)).toEqual({
			route: 'ask',
			complete: true,
			by: 'wake'
		});
		expect(ruleGate('Lol, how long should I boil an egg', lull, true)).toMatchObject({
			route: 'ask'
		});
		expect(ruleGate('Hey Lull', lull, true)).toEqual({ route: 'ask', complete: false, by: 'wake' });
	});

	it('hears idea openers with or without the name', () => {
		expect(ruleGate('Hey, I got an idea', lull, true)).toEqual({
			route: 'idea',
			complete: false,
			by: 'phrase'
		});
		expect(ruleGate('Note to self, the spare key is under the blue pot', lull, true)).toEqual({
			route: 'idea',
			complete: true,
			by: 'phrase'
		});
		expect(ruleGate('Okay Lull, write down that we need oat milk', lull, true)).toMatchObject({
			route: 'idea',
			by: 'wake'
		});
		expect(
			ruleGate('Ik heb een idee, een app die je planten water geeft', lull, true)
		).toMatchObject({ route: 'idea' });
	});

	it('leaves ordinary talk alone without asking the model', () => {
		for (const text of [
			'Can you pass me the salt please',
			'We should get pizza tonight',
			'Ik ga even koffie halen'
		]) {
			expect(ruleGate(text, lull, true)).toEqual(NONE);
		}
	});

	it('asks the model only when a word hints at Lull', () => {
		expect(ruleGate('I have no idea what time the train leaves', lull, true)).toBe('model');
		expect(ruleGate('I have no idea what time the train leaves', lull, false)).toEqual(NONE);
		expect(ruleGate('He said he had a great idea for the party', lull, true)).toBe('model');
		// The listening model wrote "Lull" as "Lowe" in the end-to-end test.
		expect(ruleGate('Hey, Lowe. What is the capital of Australia?', lull, true)).toBe('model');
		expect(ruleGate('Lowe said the capital is Canberra', lull, true)).toEqual(NONE);
	});

	it('answers to another name when configured', () => {
		const jarvis = wakeWords(['jarvis']);
		expect(ruleGate('Hey Jarvis, what time is it', jarvis, true)).toMatchObject({ route: 'ask' });
		expect(ruleGate('Hey Lull, what time is it', jarvis, false)).toEqual(NONE);
	});

	it('treats a broken model reply as no', () => {
		expect(parseModelReply('not json')).toEqual({ ...NONE, by: 'model' });
		expect(parseModelReply('{"route":"ask","complete":true}')).toEqual({
			route: 'ask',
			complete: true,
			by: 'model'
		});
	});
});

describe('names the user types', () => {
	const mister = wakeWords(['lull', 'hey mister AI']);
	const jarvis = wakeWords(['Jarvis']);

	it('hears a name of more than one word, as the speech models write it', () => {
		for (const text of [
			'Heyyy mister AI, what time is it in Tokyo',
			'Mr. A. I., what is the weather tomorrow',
			'Okay Mr. Ai, set a timer for ten minutes',
			'Hey Lull, what time is it in Tokyo'
		]) {
			expect(ruleGate(text, mister, true)).toMatchObject({
				route: 'ask',
				complete: true,
				by: 'wake'
			});
		}
		expect(ruleGate('Hey Mr. AI', mister, true)).toEqual({
			route: 'ask',
			complete: false,
			by: 'wake'
		});
		expect(ruleGate('Mister AI, I got an idea', mister, true)).toMatchObject({ route: 'idea' });
	});

	it('lets the local model judge a name that came out a little wrong', () => {
		for (const text of ['Mr. Aye, set a timer', 'He mystery, I need a timer', 'Mr. I, call mom']) {
			expect(ruleGate(text, mister, true)).toBe('model');
			expect(ruleGate(text, mister, false)).toEqual(NONE);
		}
		for (const text of ['Javis, what time is it', 'Jorvis, set a timer', 'Hey Javas, help me']) {
			expect(ruleGate(text, jarvis, true)).toBe('model');
		}
	});

	it('leaves names that only look alike alone', () => {
		for (const text of ['Mister Anderson is here', 'Mr. Smith called about the car']) {
			expect(ruleGate(text, mister, true)).toEqual(NONE);
		}
		for (const text of ['Travis is coming over later', 'He jaw this, open the door']) {
			expect(ruleGate(text, jarvis, true)).toEqual(NONE);
		}
	});

	it('shows and passes on the names as typed', () => {
		expect(spokenNames(['hey mister AI', 'lull', 'Mister  AI', ' '])).toEqual([
			'mister AI',
			'Lull'
		]);
		expect(displayName(['Jarvis', 'lull'])).toBe('Jarvis');
		expect(displayName(['lull', 'hey mister AI', 'Jarvis'])).toBe('mister AI');
		expect(displayName(['lull'])).toBe('Lull');
		expect(displayName([])).toBe('Lull');
		const prompt = modelMessages('Mr. Aye, set a timer', { names: ['Lull', 'mister AI'] })[0]!
			.content;
		expect(prompt).toContain('"mister AI"');
		expect(prompt.endsWith('Answer with JSON only.')).toBe(true);
		// The default prompt stays the same, so the model server keeps its cache.
		expect(modelMessages('x', { names: ['Lull'] })).toEqual(modelMessages('x'));
		expect(instructionsFor('ask', ['Lull'])).toBe(INSTRUCTIONS.ask);
		expect(instructionsFor('idea', ['Lull', 'mister AI'])).toBe(
			`${INSTRUCTIONS.idea} The user also calls you "mister AI".`
		);
	});
});

describe('with Dutch on', () => {
	const nl = wakeWords(['lull'], { dutch: true });

	it('takes "lol" and "lul" as the name after a greeting, and lets the model judge them alone', () => {
		for (const text of [
			'Hé lul, hoe laat is het in Tokio?',
			'Zeg lol, wat voor weer wordt het morgen?',
			'Oké lul, wat staat er morgen in mijn agenda?',
			'Hallo Lull, hoe lang moet een ei koken?'
		]) {
			expect(ruleGate(text, nl, true)).toMatchObject({ route: 'ask', by: 'wake' });
		}
		expect(ruleGate('Lol, dat filmpje was echt grappig.', nl, true)).toBe('model');
		expect(ruleGate('Lul niet zo, dat weet je best.', nl, true)).toBe('model');
		// Without Dutch, a bare "lol" stays the name: English speakers rarely say it aloud.
		expect(ruleGate('Lol, how long should I boil an egg', lull, true)).toMatchObject({
			route: 'ask'
		});
	});

	it('hears "hallo" as a greeting only', () => {
		expect(ruleGate('Hallo, hoe gaat het met je vandaag?', nl, true)).toEqual(NONE);
		expect(ruleGate('Hallo, how long should I boil an egg', lull, true)).toBe('model');
	});

	it('lets the model judge a greeting written together with the name', () => {
		expect(ruleGate('Heylul, wat is de hoofdstad van Australië?', nl, true)).toBe('model');
		expect(ruleGate('Heyl. What is the capital of Australia?', lull, true)).toBe('model');
	});

	it('knows Dutch replies', () => {
		expect(isYes('Ja, doe maar.')).toBe(true);
		expect(isYes('Prima.')).toBe(false);
		expect(isNo('Nee, niet doen.')).toBe(true);
		expect(isNo('Nein.')).toBe(true);
		expect(isCloser('Dank je wel!')).toBe(true);
		expect(isCancel('Laat maar zitten.')).toBe(true);
		expect(endsWithSendPhrase('en voeg melk toe, dat was het')).toBe(true);
		expect(ruleGate('Ik heb een ideetje, een lamp die dimt', nl, true)).toMatchObject({
			route: 'idea'
		});
	});

	it('adds Dutch rules and examples to the prompt only then', () => {
		const english = modelMessages('x');
		const dutch = modelMessages('x', { dutch: true });
		expect(english[0]!.content).not.toContain('Dutch');
		expect(dutch[0]!.content).toContain('talk Dutch');
		expect(dutch.length).toBeGreaterThan(english.length);
		expect(dutch.at(-1)).toEqual({ role: 'user', content: 'x' });
	});
});

describe('phrases during a request', () => {
	it('knows never mind, thanks and that is it', () => {
		expect(isCancel('Never mind.')).toBe(true);
		expect(isCancel('never mind the weather, what about tomorrow')).toBe(false);
		expect(isCloser('Thanks!')).toBe(true);
		expect(endsWithSendPhrase('and add milk, that is it')).toBe(true);
	});
});
