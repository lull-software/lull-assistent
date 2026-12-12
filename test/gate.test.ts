import { describe, expect, it } from 'vitest';
import { NONE, parseModelReply, ruleGate } from '../src/core/gate.ts';
import { endsWithSendPhrase, isCancel, isCloser, wakeWords } from '../src/core/phrases.ts';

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

describe('phrases during a request', () => {
	it('knows never mind, thanks and that is it', () => {
		expect(isCancel('Never mind.')).toBe(true);
		expect(isCancel('never mind the weather, what about tomorrow')).toBe(false);
		expect(isCloser('Thanks!')).toBe(true);
		expect(endsWithSendPhrase('and add milk, that is it')).toBe(true);
	});
});
