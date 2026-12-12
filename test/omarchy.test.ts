import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

// The Omarchy bar widget: its pure helpers (omarchy/Logic.js, loaded the way QML would, as a
// plain script) and static checks on its QML and translations.

const dir = fileURLToPath(new URL('../omarchy', import.meta.url));
const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');

const Logic: Record<string, any> = {};
vm.runInNewContext(read('Logic.js').replace(/^\.pragma library$/m, ''), Logic);

const MODES = [
	'off',
	'muted',
	'listening',
	'problem',
	'capturing',
	'thinking',
	'followup',
	'asking',
	'talking'
];

const status = (fields: Record<string, unknown> = {}) => ({
	version: '0.1.0',
	protocol: 1,
	pid: 1,
	muted: false,
	speaking: false,
	phase: 'listening',
	route: null,
	provider: 'claude',
	draft: null,
	turn: null,
	question: null,
	problems: [],
	engines: {},
	stats: {},
	...fields
});

describe('reading the socket', () => {
	it('reads status events and the status a method answers with', () => {
		const event = Logic.parse(JSON.stringify({ event: 'status', data: status({ muted: true }) }));
		expect(event).toMatchObject({ muted: true, phase: 'listening', provider: 'claude' });
		const answer = Logic.parse(JSON.stringify({ id: 3, result: status({ phase: 'thinking' }) }));
		expect(answer.phase).toBe('thinking');
	});

	it('ignores everything else', () => {
		expect(Logic.parse('not json')).toBeNull();
		expect(Logic.parse('null')).toBeNull();
		expect(Logic.parse(JSON.stringify({ event: 'turn', data: {} }))).toBeNull();
		expect(
			Logic.parse(JSON.stringify({ id: 1, error: { code: 'busy', message: 'x' } }))
		).toBeNull();
		expect(Logic.parse(JSON.stringify({ id: 1, result: null }))).toBeNull();
		expect(
			Logic.parse(JSON.stringify({ event: 'status', data: status({ phase: 'dancing' }) }))
		).toBeNull();
	});

	it('trims and limits what it keeps', () => {
		const problems = Array.from({ length: 9 }, (_, i) => ({
			code: `p${i}`,
			message: 'x'.repeat(500)
		}));
		const s = Logic.readStatus(
			status({
				provider: 'someone-else',
				problems: [...problems, { code: 'empty', message: '  ' }, 'junk'],
				draft: { route: 'ask', text: 'word '.repeat(100) }
			})
		);
		expect(s.provider).toBe('claude');
		expect(s.problems).toHaveLength(4);
		expect(s.problems[0].message.length).toBeLessThanOrEqual(240);
		expect(s.draft.length).toBeLessThanOrEqual(200);
		expect(s.draft.endsWith('…')).toBe(true);
	});

	it('reads the name for the hints, one line of at most 40 characters', () => {
		expect(Logic.readStatus(status({ name: 'mister AI' })).name).toBe('mister AI');
		expect(Logic.readStatus(status()).name).toBe('Lull');
		expect(Logic.readStatus(status({ name: '  ' })).name).toBe('Lull');
		expect(Logic.readStatus(status({ name: 42 })).name).toBe('Lull');
		expect(Logic.readStatus(status({ name: 'a\nb' })).name).toBe('a b');
		expect(Logic.readStatus(status({ name: 'x'.repeat(80) })).name).toHaveLength(40);
		expect(Logic.withName('Say "Hey %1" to ask something.', 'mister AI')).toBe(
			'Say "Hey mister AI" to ask something.'
		);
		expect(Logic.withName('Click to unmute.', 'Jarvis')).toBe('Click to unmute.');
		expect(Logic.withName('Say "Hey %1".', '')).toBe('Say "Hey Lull".');
	});

	it('keeps markup as text: the widget shows it plain, never as rich text', () => {
		const hostile = '<img src="https://example.invalid/t.png"> <b>bold</b>';
		const s = Logic.readStatus(
			status({ turn: { route: 'ask', request: hostile, reply: hostile, status: 'done' } })
		);
		expect(s.turn.said).toBe(hostile);
		expect(s.turn.reply).toBe(hostile);
	});
});

describe('turns', () => {
	it('shows the title of an idea note and a plain answer to a question', () => {
		const idea = Logic.readTurn({
			route: 'idea',
			heard: 'i got an idea a lamp',
			request: null,
			reply: '# A lamp that dims\n\nIt fades out.\n\n- No recording',
			status: 'done',
			startedAt: 1000
		});
		expect(idea).toMatchObject({
			route: 'idea',
			said: 'i got an idea a lamp',
			reply: 'A lamp that dims'
		});
		const ask = Logic.readTurn({
			route: 'ask',
			request: 'How far is the moon?',
			reply: '**About** 384,400 km.\n- `light`: one second',
			status: 'done'
		});
		expect(ask.reply).toBe('About 384,400 km. light: one second');
	});

	it('keeps the failure code and drops bad values', () => {
		const t = Logic.readTurn({
			route: 'ask',
			provider: 'codex',
			request: 'x',
			status: 'exploded',
			error: { code: 'limit', message: 'usage limit' },
			startedAt: 'yesterday',
			typed: 'yes'
		});
		expect(t).toMatchObject({
			provider: 'codex',
			status: 'done',
			errorCode: 'limit',
			startedAt: 0,
			typed: false
		});
		expect(Logic.readTurn(null)).toBeNull();
	});

	it('names every failure the daemon reports', () => {
		for (const code of ['limit', 'not_signed_in', 'not_installed', 'session_lost', 'timeout'])
			expect(Logic.failureKey(code)).toBe(`failure.${code}`);
		expect(Logic.failureKey('failed')).toBe('failure.other');
		expect(Logic.failureKey(undefined)).toBe('failure.other');
	});
});

describe('what the bar shows', () => {
	const s = (fields: Record<string, unknown>) => Logic.readStatus(status(fields));

	it('picks one mode', () => {
		expect(Logic.modeOf(false, s({}))).toBe('off');
		expect(Logic.modeOf(true, null)).toBe('off');
		expect(Logic.modeOf(true, s({ muted: true, problems: [{ code: 'mic', message: 'x' }] }))).toBe(
			'muted'
		);
		expect(Logic.modeOf(true, s({ problems: [{ code: 'mic', message: 'x' }] }))).toBe('problem');
		expect(
			Logic.modeOf(true, s({ phase: 'capturing', problems: [{ code: 'mic', message: 'x' }] }))
		).toBe('capturing');
		expect(Logic.modeOf(true, s({ phase: 'followup' }))).toBe('followup');
		expect(Logic.modeOf(true, s({ phase: 'talking' }))).toBe('talking');
		expect(Logic.modeOf(true, s({}))).toBe('listening');
	});

	it('shows a question while a turn waits for it, also when muted', () => {
		const question = { id: 'q', title: 'Use create_event from calendar', detail: 'a: 1\n\nb:   2' };
		const asking = s({ phase: 'thinking', muted: true, question });
		expect(asking.question).toEqual({ title: question.title, detail: 'a: 1\nb: 2' });
		expect(Logic.modeOf(true, asking)).toBe('asking');
		expect(s({ phase: 'listening', question }).question).toBeNull();
		expect(s({ phase: 'thinking', question: { title: 42 } }).question).toBeNull();
		const long = s({ phase: 'thinking', question: { title: 't', detail: 'x\n'.repeat(20) } });
		expect(long.question.detail.split('\n')).toHaveLength(8);
	});

	it('has a glyph for every mode', () => {
		for (const mode of MODES) expect(Logic.glyph(mode)).toMatch(/^[\u{F0000}-\u{FFFFF}]$/u);
		expect(Logic.glyph('nonsense')).toBe(Logic.glyph('off'));
	});

	it('sends only fixed requests', () => {
		expect(JSON.parse(Logic.request(4, 'toggle'))).toEqual({ id: 4, method: 'toggle' });
		expect(Logic.request(1, 'subscribe').endsWith('\n')).toBe(true);
		expect(JSON.parse(Logic.answerRequest(5, true)).params).toEqual({ allow: true });
		expect(JSON.parse(Logic.answerRequest(6, 'yes')).params).toEqual({ allow: false });
	});
});

describe('the QML', () => {
	const qml = fs.readdirSync(dir).filter((f) => f.endsWith('.qml'));
	const source = qml.map(read).join('\n');

	it('shows every text as plain text', () => {
		for (const file of qml) {
			const text = read(file);
			for (const match of text.matchAll(/\bText\s*\{/g)) {
				let depth = 0;
				let end = match.index!;
				for (; end < text.length; end++) {
					if (text[end] === '{') depth++;
					else if (text[end] === '}' && --depth === 0) break;
				}
				expect(text.slice(match.index, end), `${file}: a Text without plain text`).toContain(
					'textFormat: Text.PlainText'
				);
			}
		}
		expect(source).not.toMatch(/\bLabel\s*\{|RichText|StyledText|MarkdownText/);
	});

	const qmllint = ['/usr/lib/qt6/bin/qmllint', '/usr/bin/qmllint'].find((p) => fs.existsSync(p));
	it.skipIf(!qmllint)('parses', () => {
		const files = qml.map((f) => path.join(dir, f));
		const lint = spawnSync(qmllint!, files, { encoding: 'utf8' });
		expect(`${lint.stdout}${lint.stderr}`).not.toMatch(/\[syntax\]/);
	});

	it('runs no commands', () => {
		expect(source).not.toMatch(/\.run\(|Process\s*\{|execDetached|startDetached/);
	});

	it('has every string in English and Dutch', () => {
		const en = JSON.parse(read('i18n/en.json'));
		const nl = JSON.parse(read('i18n/nl.json'));
		expect(Object.keys(nl).sort()).toEqual(Object.keys(en).sort());
		// Every key the QML names, also inside a condition such as t.typed ? "turn.typed" : ...
		const keys = /"((?:state|hint|turn|failure|action|off|question)\.[A-Za-z_.]+|title)"/g;
		const used = new Set<string>([...source.matchAll(keys)].map((m) => m[1] ?? ''));
		expect(used).toContain('turn.typed');
		for (const mode of MODES) used.add(`state.${mode}`).add(`hint.${mode}`);
		for (const code of ['limit', 'not_signed_in', 'not_installed', 'session_lost', 'timeout', 'x'])
			used.add(Logic.failureKey(code));
		for (const key of used) expect(en, `missing ${key}`).toHaveProperty([key]);
	});

	it('is the plugin the manifest names', () => {
		const manifest = JSON.parse(fs.readFileSync(path.resolve(dir, '../manifest.json'), 'utf8'));
		expect(manifest.id).toBe('software.lull.assistent');
		expect(fs.existsSync(path.resolve(dir, '..', manifest.entryPoints.barWidget))).toBe(true);
	});
});
