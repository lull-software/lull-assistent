import { describe, expect, it } from 'vitest';
import {
	initialState,
	step,
	type Effect,
	type Event,
	type MachineSettings,
	type State
} from '../src/core/machine.ts';
import { wakeWords } from '../src/core/phrases.ts';
import type { GateVerdict } from '../src/core/types.ts';

const settings: MachineSettings = {
	wake: wakeWords(['sail', 'mister AI']),
	provider: 'claude',
	speak: false,
	talkOver: false,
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
			[0, heard('hey sail what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }]
		]);
		expect(state.phase.kind).toBe('thinking');
		const r = runEffect(effects);
		expect(r?.turn.heard).toBe('hey sail what is the capital of australia');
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
			[0, heard('hey sail', { route: 'ask', complete: false, by: 'wake' })],
			[6000, { type: 'timeout', timer: 'capture' }]
		]);
		expect(state.phase.kind).toBe('listening');
		expect(runEffect(effects)).toBeUndefined();
		expect(effects).toContainEqual({ type: 'sound', sound: 'cancel' });
	});

	it('does not send while the user is still talking', () => {
		const { effects } = run([
			[0, heard('hey sail what is the weather', ask)],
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
			[0, heard('hey sail', { route: 'ask', complete: false, by: 'wake' })],
			[2000, heard('never mind')]
		]);
		expect(state.phase.kind).toBe('listening');
		expect(runEffect(effects)).toBeUndefined();
	});

	it('resumes the provider session for a follow-up and stops on thanks', () => {
		const first = run([
			[0, heard('hey sail what is the capital of australia', ask)],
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
			[0, heard('hey sail what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: 'sess-1' }],
			[11_000, { type: 'timeout', timer: 'followup' }]
		]);
		const later = run(
			[
				[400_000, heard('hey sail how long should i boil an egg', ask)],
				[401_200, { type: 'timeout', timer: 'capture' }]
			],
			first.state,
			'later'
		);
		expect(runEffect(later.effects)?.resume).toBeNull();
	});

	it('continues a recent question, so "how many people live there" works', () => {
		const first = run([
			[0, heard('hey sail what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: 'sess-1' }],
			[11_000, { type: 'timeout', timer: 'followup' }]
		]);
		const later = run(
			[
				[60_000, heard('hey sail how many people live there', ask)],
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
			[0, heard('hey sail what is the capital of australia', ask)],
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
			[0, heard('hey sail what is the capital of australia', ask)],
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
			[0, heard('hey sail one', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[2000, { type: 'replyDone', turnId: 'id1', text: 'ok', sessionId: 'gone' }],
			[3000, heard('and two')],
			[4200, { type: 'timeout', timer: 'capture' }]
		]);
		const turnId = runEffect(first.effects.filter((e) => e.type === 'run').slice(-1))!.turn.id;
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
			[0, heard('hey sail what is the capital of australia', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			[1500, { type: 'cancel' }],
			[3000, { type: 'replyDone', turnId: 'id1', text: 'Canberra.', sessionId: null }]
		]);
		expect(state.lastTurn?.status).toBe('cancelled');
		expect(state.phase.kind).toBe('listening');
	});
});

describe('reading answers aloud', () => {
	const talking = initialState({ ...settings, speak: true }, false);
	const asked: [number, Event][] = [
		[0, heard('hey sail what time is it in tokyo', ask)],
		[1200, { type: 'timeout', timer: 'capture' }],
		[3000, { type: 'replyDone', turnId: 'id1', text: '**Twenty past nine.**', sessionId: 's1' }]
	];
	const say = (id: string, text: string, more = false, lang = 'en') =>
		({ type: 'speak', id, text, more, lang }) as const;

	it('says the answer instead of chiming, and opens the follow-up once it is said', () => {
		const said = run(asked, talking);
		expect(said.state.phase).toMatchObject({ kind: 'talking', id: 'id3' });
		expect(said.effects).toContainEqual(say('id3', 'Twenty past nine.'));
		expect(said.effects).not.toContainEqual({ type: 'sound', sound: 'done' });

		const done = run([[9000, { type: 'spoken', id: 'id3' }]], said.state);
		expect(done.state.phase).toMatchObject({ kind: 'followup', until: 17_000 });
		expect(done.effects).toEqual([{ type: 'timer', timer: 'followup', at: 17_000 }]);
	});

	it('hears itself without reacting, and stops on "stop"', () => {
		const said = run(asked, talking);
		const echo = run([[4000, heard('Twenty past nine. Shall I set a timer?')]], said.state);
		expect(echo.state.phase.kind).toBe('talking');
		expect(echo.effects).toEqual([{ type: 'release', utteranceIds: [uid] }]);

		const stopped = run([[5000, heard('Sail, stop.')]], said.state);
		expect(stopped.state.phase.kind).toBe('listening');
		expect(stopped.effects).toContainEqual({ type: 'hush', id: 'id3' });
		const late = run([[6000, { type: 'spoken', id: 'id3' }]], stopped.state);
		expect(late.state.phase.kind).toBe('listening');
		expect(late.effects).toEqual([]);
	});

	it('stops talking on cancel and on mute', () => {
		const said = run(asked, talking);
		for (const event of [{ type: 'cancel' }, { type: 'mute' }] as Event[]) {
			const { state, effects } = run([[4000, event]], said.state);
			expect(state.phase.kind).toBe('listening');
			expect(effects).toContainEqual({ type: 'hush', id: 'id3' });
		}
	});

	it('stops talking for a typed request, which continues the conversation', () => {
		const said = run(asked, talking);
		const typed = run(
			[[4000, { type: 'typed', text: 'and in Sydney?', route: 'ask' }]],
			said.state,
			'next'
		);
		expect(typed.effects).toContainEqual({ type: 'hush', id: 'id3' });
		expect(runEffect(typed.effects)?.resume).toBe('s1');
	});

	const welcome: Event = {
		type: 'typed',
		text: 'It is 08:12. Welcome me.',
		route: 'ask',
		aloud: true
	};

	it('starts a new conversation for a typed request it answers aloud', () => {
		const before = run(
			[
				[0, { type: 'typed', text: 'set up my welcome', route: 'ask' }],
				[900, { type: 'replyDone', turnId: 'id1', text: 'Done.', sessionId: 's0' }]
			],
			talking
		);
		const { effects } = run([[2000, welcome]], before.state, 'new');
		expect(runEffect(effects)?.resume).toBeNull();
	});

	it('reads the answer to a typed request aloud when asked to, then listens for a follow-up', () => {
		const { state, effects } = run([[0, welcome]], talking);
		const { turn } = runEffect(effects)!;
		expect(turn).toMatchObject({ typed: false, request: 'It is 08:12. Welcome me.' });
		const read = run(
			[
				[
					9000,
					{ type: 'replyDone', turnId: turn.id, text: 'Good morning. It is dry.', sessionId: 's1' }
				],
				[15_000, { type: 'spoken', id: 'said1' }]
			],
			state,
			'said'
		);
		expect(read.effects).toContainEqual(
			expect.objectContaining({ type: 'speak', text: 'Good morning. It is dry.' })
		);
		expect(read.state.phase).toMatchObject({
			kind: 'followup',
			conversationId: turn.conversationId
		});
	});

	it('stays quiet for a typed request or while muted, and chimes instead', () => {
		const typed = run(
			[
				[0, { type: 'typed', text: 'what time is it in tokyo', route: 'ask' }],
				[1000, { type: 'replyDelta', turnId: 'id1', text: 'Twenty past nine. It is' }],
				[2000, { type: 'replyDone', turnId: 'id1', text: 'Twenty past nine.', sessionId: null }]
			],
			talking
		);
		const muted = run([...asked.slice(0, 2), [1500, { type: 'mute' }], asked[2]!], talking);
		for (const { state, effects } of [typed, muted]) {
			expect(state.phase.kind).not.toBe('talking');
			expect(effects.some((e) => e.type === 'speak')).toBe(false);
			expect(effects).toContainEqual({ type: 'sound', sound: 'done' });
		}
	});

	it('chimes for an order it carried out, shows what it did, and does not read it', () => {
		const orders: [number, Event][] = [
			[0, heard('hey sail start a thread in lull to fix the login', ask)],
			[1200, { type: 'timeout', timer: 'capture' }]
		];
		const reply = 'Started a thread in Lull to fix the login. It runs on Sonnet.';
		for (const marked of [`✓ ${reply}`, `✅ ${reply}`, `\n✓${reply}`]) {
			const { state, effects } = run(
				[
					...orders,
					[2000, { type: 'replyDelta', turnId: 'id1', text: '✓' }],
					[2100, { type: 'replyDelta', turnId: 'id1', text: marked.slice(0, 30) }],
					[3000, { type: 'replyDone', turnId: 'id1', text: marked, sessionId: 's1' }]
				],
				talking
			);
			expect(effects.some((e) => e.type === 'speak')).toBe(false);
			expect(effects).toContainEqual({ type: 'sound', sound: 'done' });
			expect(effects).toContainEqual({
				type: 'finished',
				turn: expect.objectContaining({ status: 'done', reply })
			});
			expect(state.phase.kind).toBe('followup');
		}
	});

	it('finishes the sentences it was reading when the last message is an order carried out', () => {
		const { effects } = run(
			[
				[0, heard('hey sail start a thread in lull to fix the login', ask)],
				[1200, { type: 'timeout', timer: 'capture' }],
				[2000, { type: 'replyDelta', turnId: 'id1', text: 'Let me look. One moment. I' }],
				[2500, { type: 'replyDelta', turnId: 'id1', text: '✓ Started a thread.' }],
				[3000, { type: 'replyDone', turnId: 'id1', text: '✓ Started a thread.', sessionId: null }]
			],
			talking
		);
		expect(effects.filter((e) => e.type === 'speak')).toEqual([
			say('id3', 'Let me look. One moment.', true),
			say('id3', 'I', false)
		]);
	});

	it('says nothing when an idea is saved, and chimes instead', () => {
		const { effects } = run(
			[
				[0, heard('I got an idea a lamp that dims when I talk', ideaOpener)],
				[7000, { type: 'timeout', timer: 'capture' }]
			],
			talking
		);
		expect(effects.some((e) => e.type === 'speak')).toBe(false);
		const idea = run(
			[
				[0, heard('I got an idea', ideaOpener)],
				[1000, heard('a lamp that dims when I talk')],
				[2400, { type: 'timeout', timer: 'capture' }],
				[3000, { type: 'replyDelta', turnId: 'id1', text: '# A dimming lamp\n\nA lamp. It' }],
				[
					4000,
					{ type: 'replyDone', turnId: 'id1', text: '# A dimming lamp\n\nA lamp.', sessionId: null }
				]
			],
			talking
		);
		expect(idea.effects.some((e) => e.type === 'speak')).toBe(false);
		expect(idea.effects).toContainEqual({ type: 'sound', sound: 'done' });
		expect(idea.state.phase.kind).toBe('followup');
	});

	it('plays a voice sample, and listens again afterwards without a follow-up', () => {
		const sample = run([[0, { type: 'preview', text: 'Hi, this is how I sound.' }]], talking);
		expect(sample.state.phase).toMatchObject({ kind: 'talking', conversation: null });
		expect(sample.effects).toEqual([say('id1', 'Hi, this is how I sound.')]);
		const done = run([[3000, { type: 'spoken', id: 'id1' }]], sample.state);
		expect(done.state.phase.kind).toBe('listening');
		expect(done.effects).toEqual([]);

		const busy = run([...asked.slice(0, 2), [1500, { type: 'preview', text: 'Hi.' }]], talking);
		expect(busy.state.phase.kind).toBe('thinking');
	});
});

describe('reading an answer while it streams in', () => {
	const talking = initialState({ ...settings, speak: true }, false);
	const say = (id: string, text: string, more = false, lang = 'en') =>
		({ type: 'speak', id, text, more, lang }) as const;
	const delta = (at: number, text: string): [number, Event] => [
		at,
		{ type: 'replyDelta', turnId: 'id1', text }
	];
	const asked: [number, Event][] = [
		[0, heard('hey sail what is the capital of australia', ask)],
		[1200, { type: 'timeout', timer: 'capture' }],
		delta(2000, 'Canberra is the capital'),
		delta(2100, 'Canberra is the capital of Australia. About'),
		delta(2200, 'Canberra is the capital of Australia. About 470 thousand people live there.')
	];
	const full = 'Canberra is the capital of Australia. About 470 thousand people live there.';
	const done: [number, Event] = [
		2300,
		{ type: 'replyDone', turnId: 'id1', text: full, sessionId: 's1' }
	];

	it('starts on the first whole sentence and says the rest once the answer is done', () => {
		const streaming = run(asked, talking);
		expect(streaming.state.phase).toMatchObject({ kind: 'thinking', reading: { talk: 'id3' } });
		expect(streaming.effects.filter((e) => e.type === 'speak')).toEqual([
			say('id3', 'Canberra is the capital of Australia.', true)
		]);

		const finished = run([done], streaming.state, 'later');
		expect(finished.state.phase).toMatchObject({ kind: 'talking', id: 'id3' });
		expect(finished.effects).toContainEqual(say('id3', 'About 470 thousand people live there.'));
		expect(finished.effects).not.toContainEqual({ type: 'sound', sound: 'done' });
		const followUp = run([[9000, { type: 'spoken', id: 'id3' }]], finished.state);
		expect(followUp.state.phase.kind).toBe('followup');
	});

	it('ends the talk with nothing more to say once a long answer was cut short', () => {
		const long = Array.from({ length: 30 }, (_, i) => `This is sentence number ${i + 1}.`);
		const streaming = run([...asked.slice(0, 2), delta(2000, long.join(' '))], talking);
		const [first] = streaming.effects.filter((e) => e.type === 'speak');
		expect(first).toMatchObject({
			more: true,
			text: expect.stringMatching(/The rest is on screen\.$/)
		});
		const finished = run(
			[[2300, { type: 'replyDone', turnId: 'id1', text: long.join(' '), sessionId: null }]],
			streaming.state,
			'later'
		);
		expect(finished.effects.filter((e) => e.type === 'speak')).toEqual([say('id3', '')]);
	});

	it('hears itself while it reads, and "stop" lets the answer finish on screen only', () => {
		const streaming = run(asked, talking);
		const echo = run([[2250, heard('Canberra is the capital of Australia.')]], streaming.state);
		expect(echo.state.phase).toMatchObject({ kind: 'thinking', reading: { talk: 'id3' } });
		expect(echo.effects).toEqual([{ type: 'release', utteranceIds: [uid] }]);

		const stopped = run([[2250, heard('stop')], done], streaming.state);
		expect(stopped.effects).toContainEqual({ type: 'hush', id: 'id3' });
		expect(stopped.effects.filter((e) => e.type === 'speak')).toEqual([]);
		expect(stopped.effects).not.toContainEqual({ type: 'sound', sound: 'done' });
		expect(stopped.state.phase.kind).toBe('listening');
		expect(stopped.state.lastTurn).toMatchObject({ status: 'done', reply: full });
	});

	it('takes cancel as Stop while it reads, and the request goes on', () => {
		const streaming = run(asked, talking);
		const stopped = run([[2250, { type: 'cancel' }]], streaming.state);
		expect(stopped.effects).toEqual([{ type: 'hush', id: 'id3' }]);
		expect(stopped.state.phase.kind).toBe('thinking');
		const cancelled = run([[2260, { type: 'cancel' }]], stopped.state);
		expect(cancelled.effects).toContainEqual({ type: 'abort', turnId: 'id1' });
	});

	it('stops reading on mute or a failure', () => {
		const streaming = run(asked, talking);
		const muted = run([[2250, { type: 'mute' }], done], streaming.state);
		expect(muted.effects).toContainEqual({ type: 'hush', id: 'id3' });
		expect(muted.effects.filter((e) => e.type === 'speak')).toEqual([]);

		const failed = run(
			[[2250, { type: 'replyFailed', turnId: 'id1', error: { code: 'failed', message: 'x' } }]],
			streaming.state
		);
		expect(failed.effects).toContainEqual({ type: 'hush', id: 'id3' });
		expect(failed.effects).toContainEqual({ type: 'sound', sound: 'error' });
	});

	it('stops talking to ask, hears the answer, and reads on after the tool ran', () => {
		const steps: [number, Event][] = [
			[0, heard('hey sail mail bob that I am late', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			delta(2000, 'I will mail Bob now. One'),
			delta(2050, 'I will mail Bob now. One moment.'),
			[2100, { type: 'ask', id: 'q1', title: 'Send mail?', detail: 'To Bob' }]
		];
		const asking = run(steps, talking);
		expect(asking.effects).toContainEqual(say('id3', 'I will mail Bob now.', true));
		expect(asking.effects).toContainEqual({ type: 'hush', id: 'id3' });
		expect(asking.state.phase).toMatchObject({ kind: 'thinking', reading: { talk: null } });

		const yes = run([[2500, heard('yes')]], asking.state, 'later');
		expect(yes.effects).toContainEqual({ type: 'answered', id: 'q1', allow: true, reason: '' });

		const after = run(
			[
				delta(3000, ''),
				delta(3100, 'Done, Bob knows. Anything'),
				[
					3200,
					{
						type: 'replyDone',
						turnId: 'id1',
						text: 'Done, Bob knows. Anything else?',
						sessionId: null
					}
				]
			],
			yes.state,
			'later'
		);
		expect(after.effects.filter((e) => e.type === 'speak')).toEqual([
			say('later1', 'One moment.', true),
			say('later1', 'Done, Bob knows.', true),
			say('later1', 'Anything else?')
		]);
	});

	it('reads the end of a message the provider left for a tool, then the answer', () => {
		const steps: [number, Event][] = [
			[0, heard('hey sail what is the weather', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			delta(2000, 'Let me look that up.'),
			delta(2100, ''),
			delta(5000, 'It is 8 degrees.'),
			[5100, { type: 'replyDone', turnId: 'id1', text: 'It is 8 degrees.', sessionId: null }]
		];
		const { effects } = run(steps, talking);
		expect(effects.filter((e) => e.type === 'speak')).toEqual([
			say('id3', 'Let me look that up.', true),
			say('id3', 'It is 8 degrees.')
		]);
	});

	it('reads a Dutch answer as Dutch from its first sentence', () => {
		const steps: [number, Event][] = [
			[0, heard('hey sail wat is de hoofdstad van australie', ask)],
			[1200, { type: 'timeout', timer: 'capture' }],
			delta(2000, 'Canberra. Het')
		];
		const { effects } = run(steps, talking);
		expect(effects).toContainEqual(say('id3', 'Canberra.', true, 'nl'));
	});
});

describe('asking at the first pause', () => {
	const talking = initialState({ ...settings, speak: true }, false);
	const say = (id: string, text: string, more = false, lang = 'en') =>
		({ type: 'speak', id, text, more, lang }) as const;
	const full = 'Canberra is the capital of Australia. About 470 thousand people live there.';
	const delta = (at: number, text: string, turnId = 'id1'): [number, Event] => [
		at,
		{ type: 'replyDelta', turnId, text, sessionId: 's1' }
	];
	const done = (at: number, turnId = 'id1'): [number, Event] => [
		at,
		{ type: 'replyDone', turnId, text: full, sessionId: 's1' }
	];
	const order = (id: string, tool: string): Event => ({
		type: 'ask',
		id,
		title: 'Do it',
		detail: '',
		tool
	});

	it('asks the provider at once, makes the first sentence, and says nothing until the user is done', () => {
		const held = run(
			[
				[0, heard('hey sail what is the capital of australia', ask)],
				delta(600, 'Canberra is the capital of Australia. About'),
				done(1000)
			],
			talking
		);
		expect(runEffect(held.effects)).toMatchObject({ turn: { id: 'id1' }, utteranceIds: [uid] });
		expect(held.effects).toContainEqual({
			type: 'prepare',
			text: 'Canberra is the capital of Australia.',
			lang: 'en'
		});
		expect(held.effects.some((e) => e.type === 'speak' || e.type === 'finished')).toBe(false);
		expect(held.state.phase.kind).toBe('capturing');

		const said = run([[1200, { type: 'timeout', timer: 'capture' }]], held.state, 'later');
		expect(said.state.phase).toMatchObject({ kind: 'talking', conversation: { id: 'id2' } });
		expect(said.effects).toContainEqual({ type: 'release', utteranceIds: [uid] });
		expect(said.effects).toContainEqual(
			say('later1', 'Canberra is the capital of Australia.', true)
		);
		expect(said.effects).toContainEqual(say('later1', 'About 470 thousand people live there.'));
		expect(said.effects).toContainEqual(
			expect.objectContaining({ type: 'finished', turn: expect.objectContaining({ reply: full }) })
		);
		expect(said.state.conversations.ask?.sessionId).toBe('s1');
	});

	it('starts again with the whole request when the user goes on', () => {
		const first = run([
			[0, heard('hey sail what is the capital of', ask)],
			[700, { type: 'speechStart' }],
			delta(800, 'The capital of what?')
		]);
		const firstIds = runEffect(first.effects)!.utteranceIds;
		const again = run([[1500, heard('australia')]], first.state, 'more');
		expect(again.effects).toContainEqual({ type: 'abort', turnId: 'id1' });
		expect(runEffect(again.effects)).toMatchObject({
			turn: { id: 'more1', heard: 'hey sail what is the capital of australia' },
			utteranceIds: [...firstIds, uid],
			resume: 's1'
		});
		const before = run([[0, heard('hey sail what is the capital of', ask)]]);
		const quick = run([[900, heard('australia')]], before.state, 'quick');
		expect(runEffect(quick.effects)?.resume).toBeNull();
		expect(again.effects).toContainEqual({ type: 'timer', timer: 'capture', at: 2700 });

		const late = run(
			[
				delta(1600, 'The capital of what? Please'),
				[1700, { type: 'replyFailed', turnId: 'id1', error: { code: 'aborted', message: 'x' } }]
			],
			again.state
		);
		expect(late.effects).toEqual([]);
		const sent = run([[2700, { type: 'timeout', timer: 'capture' }]], late.state);
		expect(sent.state.phase).toMatchObject({ kind: 'thinking', turn: { id: 'more1' } });
		expect(sent.state.phase).toMatchObject({ turn: { reply: '' } });
	});

	it('holds a tool question until the user is done, and turns it down if they go on', () => {
		const held = run([
			[0, heard('hey sail email bob that I am late', ask)],
			[500, order('q1', 'mcp__mail__send')]
		]);
		expect(held.effects.some((e) => e.type === 'asked' || e.type === 'answered')).toBe(false);
		const asked = run([[1200, { type: 'timeout', timer: 'capture' }]], held.state);
		expect(asked.effects).toContainEqual(
			expect.objectContaining({ type: 'asked', question: expect.objectContaining({ id: 'q1' }) })
		);

		const t3 = run(
			[[1200, { type: 'timeout', timer: 'capture' }]],
			run([[600, order('q2', 'mcp__lull__t3_start_thread')]], held.state).state
		);
		expect(t3.effects).toContainEqual({ type: 'answered', id: 'q2', allow: true, reason: '' });

		const more = run([[900, heard('for dinner')]], held.state, 'more');
		expect(more.effects).toContainEqual({ type: 'abort', turnId: 'id1' });
		expect(more.effects).toContainEqual({
			type: 'answered',
			id: 'q1',
			allow: false,
			reason: 'The user said more.'
		});
		const after = run([[2100, { type: 'timeout', timer: 'capture' }]], more.state);
		expect(after.effects.some((e) => e.type === 'asked')).toBe(false);
	});

	it('stops the early run on cancel, on mute and for a typed request', () => {
		const held = run([
			[0, heard('hey sail what is the capital of australia', ask)],
			[500, order('q1', 'mcp__mail__send')]
		]);
		const stopped = (effects: Effect[]) => {
			expect(effects).toContainEqual({ type: 'abort', turnId: 'id1' });
			expect(effects).toContainEqual(expect.objectContaining({ type: 'answered', id: 'q1' }));
			expect(effects.some((e) => e.type === 'finished')).toBe(false);
		};
		const never = run([[800, heard('never mind')]], held.state);
		stopped(never.effects);
		expect(never.effects).toContainEqual({ type: 'sound', sound: 'cancel' });
		stopped(run([[800, { type: 'mute' }]], held.state).effects);
		const typed = run(
			[[800, { type: 'typed', text: 'what time is it', route: 'ask' }]],
			held.state
		);
		stopped(typed.effects);
		expect(runEffect(typed.effects)?.turn.request).toBe('what time is it');
		expect(run([done(900)], never.state).effects).toEqual([]);
	});

	it('waits for the end silence with an idea, and sends at once on "that\'s it"', () => {
		const idea = run([
			[0, heard('hey I got an idea', ideaOpener)],
			[3000, heard('what if the bar showed the moon')]
		]);
		expect(runEffect(idea.effects)).toBeUndefined();

		const early = run([[0, heard('hey sail what is the capital of', ask)]]);
		const sent = run([[900, heard("australia, that's it")]], early.state, 'sent');
		expect(sent.effects).toContainEqual({ type: 'abort', turnId: 'id1' });
		expect(sent.state.phase).toMatchObject({ kind: 'thinking', turn: { id: 'sent1' } });
	});
});

describe('talking over Sail', () => {
	const aborted = { code: 'aborted', message: 'Cancelled.' } as const;
	const over = initialState({ ...settings, speak: true, talkOver: true }, false);
	const say = (id: string, text: string, more = false, lang = 'en') =>
		({ type: 'speak', id, text, more, lang }) as const;
	const full = 'Canberra is the capital of Australia. About 470 thousand people live there.';
	const asked: [number, Event][] = [
		[0, heard('hey sail what is the capital of australia', ask)],
		[1200, { type: 'timeout', timer: 'capture' }],
		[3000, { type: 'replyDone', turnId: 'id1', text: full, sessionId: 's1' }]
	];
	const streaming: [number, Event][] = [
		...asked.slice(0, 2),
		[2000, { type: 'replyDelta', turnId: 'id1', text: `${full} And`, sessionId: 's1' }]
	];
	const start: [number, Event] = [4000, { type: 'speechStart' }];

	it('goes quiet as soon as someone talks, and goes on after "mhm", a cough or its own voice', () => {
		const talking = run(asked, over);
		const quiet = run([start], talking.state);
		expect(quiet.effects).toEqual([
			{ type: 'pause', id: 'id3' },
			{ type: 'timer', timer: 'resume', at: 24_000 }
		]);
		expect(quiet.state.phase).toMatchObject({ kind: 'talking', paused: true });
		expect(run([[4100, { type: 'speechStart' }]], quiet.state).effects).toEqual([]);

		for (const text of ['Mhm.', 'M Hm.', 'Okay, okay.', '', 'about 470 thousand people', 'No.']) {
			const { state, effects } = run([[5000, heard(text)]], quiet.state);
			expect(effects).toEqual([
				{ type: 'clearTimer', timer: 'resume' },
				{ type: 'resume', id: 'id3' },
				{ type: 'release', utteranceIds: [uid] }
			]);
			expect(state.phase).toMatchObject({ kind: 'talking', paused: false });
		}
	});

	it('stops pausing once its own voice paused it twice, and still takes a request', () => {
		const pausedBy = (texts: string[]) =>
			texts.reduce(
				(state, text, i) =>
					run(
						[
							[4000 + i * 2000, { type: 'speechStart' }],
							[4500 + i * 2000, heard(text)]
						],
						state
					).state,
				run(asked, over).state
			);
		const hummed = run([[9000, { type: 'speechStart' }]], pausedBy(['Mhm.', 'Mhm.', 'Mhm.']));
		expect(hummed.effects).toContainEqual({ type: 'pause', id: 'id3' });

		const echoed = pausedBy(['about 470 thousand people', 'Nature.']);
		const deaf = run([[9000, { type: 'speechStart' }]], echoed);
		expect(deaf.effects).toEqual([]);
		const cut = run([[9500, heard('and how far is it from Sydney')]], deaf.state, 'next');
		expect(cut.effects).toContainEqual({ type: 'hush', id: 'id3', over: true });
		expect(cut.state.phase.kind).toBe('capturing');
	});

	it('takes anything else said over it as the next request in the same conversation', () => {
		const quiet = run([...asked, start], over);
		const cut = run([[5000, heard('and how far is it from Sydney')]], quiet.state, 'next');
		expect(cut.effects).toContainEqual({ type: 'hush', id: 'id3', over: true });
		expect(cut.effects).not.toContainEqual(expect.objectContaining({ type: 'resume' }));
		expect(cut.state.phase).toMatchObject({ kind: 'capturing', draft: { hasContent: true } });
		expect(runEffect(cut.effects)).toMatchObject({
			resume: 's1',
			turn: { heard: 'and how far is it from Sydney' }
		});
		const sent = run([[6200, { type: 'timeout', timer: 'capture' }]], cut.state, 'sent');
		expect(sent.state.phase.kind).toBe('thinking');
	});

	it('cuts an answer that is still coming in short, and keeps its session', () => {
		const reading = run([...streaming, start], over);
		expect(reading.effects).toContainEqual(say('id3', full, true));
		expect(reading.effects).toContainEqual({ type: 'pause', id: 'id3' });
		const cut = run([[5000, heard('no, I meant Austria')]], reading.state, 'next');
		expect(cut.effects).toContainEqual({ type: 'abort', turnId: 'id1' });
		expect(cut.effects).toContainEqual({ type: 'hush', id: 'id3', over: true });
		expect(cut.state.lastTurn).toMatchObject({ status: 'cancelled', reply: `${full} And` });
		expect(runEffect(cut.effects)?.resume).toBe('s1');
		const sent = run([[6200, { type: 'timeout', timer: 'capture' }]], cut.state, 'sent');
		const late = run([[6300, { type: 'replyFailed', turnId: 'id1', error: aborted }]], sent.state);
		expect(late.effects).toEqual([]);
	});

	it('still stops on "stop", and goes on by itself if nothing is heard', () => {
		const quiet = run([...asked, start], over);
		const stopped = run([[5000, heard('Sail, stop.')]], quiet.state);
		expect(stopped.state.phase.kind).toBe('listening');
		expect(stopped.effects).toContainEqual({ type: 'hush', id: 'id3' });
		const resumed = run([[24_000, { type: 'timeout', timer: 'resume' }]], quiet.state);
		expect(resumed.effects).toEqual([{ type: 'resume', id: 'id3' }]);
		expect(run([[24_000, { type: 'timeout', timer: 'resume' }]], stopped.state).effects).toEqual(
			[]
		);
	});

	it('needs the name with follow-ups off', () => {
		const noFollowUp = initialState(
			{ ...settings, speak: true, talkOver: true, followUpMs: 0 },
			false
		);
		const quiet = run([...asked, start], noFollowUp);
		const chat = run([[5000, heard('did you hear that', none)]], quiet.state);
		expect(chat.effects).toContainEqual({ type: 'resume', id: 'id3' });
		const named = run([[5000, heard('Sail, and Sydney?', ask)]], quiet.state);
		expect(named.state.phase.kind).toBe('capturing');
	});

	it('does none of this where the voice reaches the microphone', () => {
		const talking = run([...asked, start], initialState({ ...settings, speak: true }, false));
		expect(talking.effects).not.toContainEqual(expect.objectContaining({ type: 'pause' }));
		const chat = run([[5000, heard('and how far is it from Sydney')]], talking.state);
		expect(chat.state.phase.kind).toBe('talking');
	});
});
