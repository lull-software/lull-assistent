import { describe, expect, it } from 'vitest';
import {
	initialState,
	step,
	type Effect,
	type Event,
	type MachineSettings,
	type State
} from '../src/core/machine.ts';
import type { GateVerdict } from '../src/core/types.ts';

const settings: MachineSettings = {
	provider: 'claude',
	endSilenceMs: 1200,
	openerWaitMs: 6000,
	maxCaptureMs: 60_000,
	followUpMs: 8000,
	conversationMs: 300_000
};

/** Drives the machine through events at given times and keeps every effect. */
function run(
	events: [number, Event][],
	start: State = initialState(settings, false),
	prefix = 'id'
) {
	let state = start;
	let n = 0;
	const effects: Effect[] = [];
	for (const [now, event] of events) {
		const next = step(state, event, { now, newId: () => `${prefix}${++n}` });
		state = next.state;
		effects.push(...next.effects);
	}
	return { state, effects };
}

let uid = 0;
const heard = (text: string, verdict: GateVerdict | null = null): Event => ({
	type: 'heard',
	utterance: { id: ++uid, text, at: 0 },
	verdict
});
const ask: GateVerdict = { route: 'ask', complete: true, by: 'wake' };
const ideaOpener: GateVerdict = { route: 'idea', complete: false, by: 'phrase' };
const none: GateVerdict = { route: 'none', complete: false, by: 'none' };

function runEffect(effects: Effect[]) {
	return effects.find((e): e is Extract<Effect, { type: 'run' }> => e.type === 'run');
}

describe('the assistant state machine', () => {
	it('ignores ambient speech and lets go of its audio', () => {
		const { state, effects } = run([[0, heard('pass the salt', none)]]);
		expect(state.phase.kind).toBe('listening');
		expect(effects).toEqual([{ type: 'release', utteranceIds: [uid] }]);
	});

	it('sends a complete request after the end silence', () => {
		const { state, effects } = run([
			[0, heard('hey lull what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }]
		]);
		expect(state.phase.kind).toBe('thinking');
		const r = runEffect(effects);
		expect(r?.turn.heard).toBe('hey lull what is the capital of australia');
		expect(r?.resume).toBeNull();
		expect(effects).toContainEqual({ type: 'sound', sound: 'wake' });
	});

	it('waits for the idea after "I got an idea" and sends both parts', () => {
		const { effects } = run([
			[0, heard('hey I got an idea', ideaOpener)],
			[2000, { type: 'speechStart' }],
			[4000, heard('what if the bar showed the moon')],
			[5200, { type: 'timeout', timer: 'capture' }]
		]);
		const r = runEffect(effects);
		expect(r?.turn.route).toBe('idea');
		expect(r?.turn.heard).toBe('hey I got an idea what if the bar showed the moon');
		expect(r?.utteranceIds).toHaveLength(2);
	});

	it('gives up quietly when nothing follows an opener', () => {
		const { state, effects } = run([
			[0, heard('hey lull', { route: 'ask', complete: false, by: 'wake' })],
			[6000, { type: 'timeout', timer: 'capture' }]
		]);
		expect(state.phase.kind).toBe('listening');
		expect(runEffect(effects)).toBeUndefined();
		expect(effects).toContainEqual({ type: 'sound', sound: 'cancel' });
	});

	it('does not send while the user is still talking', () => {
		const { effects } = run([
			[0, heard('hey lull what is the weather', ask)],
			[800, { type: 'speechStart' }]
		]);
		const timers = effects.filter((e) => e.type === 'timer');
		expect(timers.at(-1)).toEqual({ type: 'timer', timer: 'capture', at: 20_800 });
	});

	it('sends at once on "that\'s it"', () => {
		const { state } = run([
			[0, heard('I got an idea', ideaOpener)],
			[3000, heard("a lamp that dims when the meeting ends, that's it")]
		]);
		expect(state.phase.kind).toBe('thinking');
	});

	it('cancels a capture on "never mind" without calling the provider', () => {
		const { state, effects } = run([
			[0, heard('hey lull', { route: 'ask', complete: false, by: 'wake' })],
			[2000, heard('never mind')]
		]);
		expect(state.phase.kind).toBe('listening');
		expect(runEffect(effects)).toBeUndefined();
	});

	it('resumes the provider session for a follow-up and stops on thanks', () => {
		const first = run([
			[0, heard('hey lull what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: 'sess-1' }]
		]);
		expect(first.state.phase.kind).toBe('followup');
		const followUp = run(
			[
				[5000, heard('and of new zealand')],
				[6200, { type: 'timeout', timer: 'capture' }]
			],
			first.state,
			'next'
		);
		expect(runEffect(followUp.effects)?.resume).toBe('sess-1');

		const thanks = run([[5000, heard('thank you')]], first.state);
		expect(thanks.state.phase.kind).toBe('listening');
		expect(runEffect(thanks.effects)).toBeUndefined();
	});

	it('starts a new conversation once the old one went stale', () => {
		const first = run([
			[0, heard('hey lull what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: 'sess-1' }],
			[11_000, { type: 'timeout', timer: 'followup' }]
		]);
		const later = run(
			[
				[400_000, heard('hey lull how long should i boil an egg', ask)],
				[401_200, { type: 'timeout', timer: 'capture' }]
			],
			first.state,
			'later'
		);
		expect(runEffect(later.effects)?.resume).toBeNull();
	});

	it('continues a recent question, so "how many people live there" works', () => {
		const first = run([
			[0, heard('hey lull what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: 'sess-1' }],
			[11_000, { type: 'timeout', timer: 'followup' }]
		]);
		const later = run(
			[
				[60_000, heard('hey lull how many people live there', ask)],
				[61_200, { type: 'timeout', timer: 'capture' }]
			],
			first.state,
			'later'
		);
		expect(runEffect(later.effects)?.resume).toBe('sess-1');
	});

	it('starts a new note for every new idea, and a follow-up adds to it', () => {
		const idea: GateVerdict = { route: 'idea', complete: true, by: 'phrase' };
		const first = run([
			[0, heard('note to self the spare key is under the blue pot', idea)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[2000, { type: 'replyDone', turnId: 'id1', text: '# Spare key', sessionId: 'note-1' }]
		]);
		const followUp = run(
			[
				[4000, heard('and the bike lock code is in the drawer')],
				[5200, { type: 'timeout', timer: 'capture' }]
			],
			first.state,
			'more'
		);
		expect(runEffect(followUp.effects)?.resume).toBe('note-1');
		expect(runEffect(followUp.effects)?.turn.conversationId).toBe('id2');

		const quiet = run([[11_000, { type: 'timeout', timer: 'followup' }]], first.state);
		const next = run(
			[
				[60_000, heard('quick idea a playlist that matches the weather', idea)],
				[61_200, { type: 'timeout', timer: 'capture' }]
			],
			quiet.state,
			'new'
		);
		expect(runEffect(next.effects)?.resume).toBeNull();
		expect(runEffect(next.effects)?.turn.conversationId).not.toBe('id2');
	});

	it('never resumes a session of another provider', () => {
		const first = run([
			[0, heard('hey lull what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: 'claude-1' }],
			[3100, { type: 'settings', settings: { ...settings, provider: 'codex' } }]
		]);
		const followUp = run(
			[
				[5000, heard('and of new zealand')],
				[6200, { type: 'timeout', timer: 'capture' }]
			],
			first.state,
			'next'
		);
		expect(runEffect(followUp.effects)?.resume).toBeNull();
		expect(runEffect(followUp.effects)?.turn.provider).toBe('codex');
	});

	it('keeps an answer coming after mute but closes the mic', () => {
		const { state, effects } = run([
			[0, heard('hey lull what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[1500, { type: 'mute' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: null }]
		]);
		expect(effects).toContainEqual({ type: 'mic', on: false });
		expect(state.muted).toBe(true);
		expect(state.lastTurn?.status).toBe('done');
		expect(state.phase.kind).toBe('listening');
	});

	it('forgets a session the provider lost', () => {
		const first = run([
			[0, heard('hey lull one', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[2000, { type: 'replyDone', turnId: 'id1', text: 'ok', sessionId: 'gone' }],
			[3000, heard('and two')],
			[4200, { type: 'timeout', timer: 'capture' }]
		]);
		const turnId = runEffect(first.effects.slice(-2))!.turn.id;
		const failed = run(
			[[5000, { type: 'replyFailed', turnId, error: { code: 'session_lost', message: 'x' } }]],
			first.state
		);
		expect(failed.state.conversations.ask).toBeUndefined();
	});

	it('runs a typed request right away, even while muted', () => {
		const { state, effects } = run(
			[[0, { type: 'typed', text: 'Summarise solar panels', route: 'ask' }]],
			initialState(settings, true)
		);
		expect(state.phase.kind).toBe('thinking');
		expect(runEffect(effects)?.turn.request).toBe('Summarise solar panels');
	});

	it('ignores replies for a turn that was cancelled', () => {
		const { state } = run([
			[0, heard('hey lull what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[1500, { type: 'cancel' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: null }]
		]);
		expect(state.lastTurn?.status).toBe('cancelled');
		expect(state.phase.kind).toBe('listening');
	});
});
