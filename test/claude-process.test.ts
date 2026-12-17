import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeProvider } from '../src/engine/providers/claude.ts';
import type { Provider } from '../src/engine/providers/provider.ts';

// A stand-in for Claude Code 2.1.352 in stream-json mode. It answers with its process number and
// the questions it was asked, so a test sees which process answered and what that one remembers.
const CLI = `#!${process.execPath}
const fs = require('node:fs');
const log = (line) => fs.appendFileSync(process.env.LOG, line + '\\n');
const at = process.argv.indexOf('--resume');
const session = at > 0 ? process.argv[at + 1] : 's-' + process.pid;
log('start ' + (at > 0 ? 'resume ' + session : 'new'));
const out = (o) => process.stdout.write(JSON.stringify({ ...o, session_id: session }) + '\\n');
const asked = [];
let timer;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
	const m = JSON.parse(line);
	if (m.type === 'control_request') {
		log('interrupt');
		if (asked.at(-1) === 'stuck') return;
		clearTimeout(timer);
		return out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['x'] });
	}
	const q = m.message.content;
	asked.push(q);
	const text = process.pid + ': ' + asked.join(', ');
	out({ type: 'stream_event', event: { type: 'message_start' } });
	out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
	if (q === 'limit') return out({ type: 'result', is_error: true, result: 'Claude usage limit reached' });
	timer = setTimeout(
		() => out({ type: 'result', is_error: false, result: text }),
		q === 'slow' || q === 'stuck' ? 60_000 : 5
	);
}).on('close', () => { log('end'); process.exit(0); });
process.on('SIGTERM', () => { log('end'); process.exit(0); });
`;

let dir: string;
let claude: Provider;
const log = () => {
	const file = path.join(dir, 'log');
	return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
};
const starts = () => log().filter((l) => l.startsWith('start')).length;
const until = async (ready: () => boolean) => {
	for (let i = 0; i < 300 && !ready(); i++) await new Promise((r) => setTimeout(r, 10));
	expect(ready()).toBe(true);
};
const ask = (prompt: string, resume: string | null = null, instructions = 'Be brief.') =>
	claude.run({ prompt, instructions, resume, cwd: dir }, () => {});
const provider = (ready: boolean) =>
	claudeProvider({ command: path.join(dir, 'claude'), model: 'sonnet', tools: [], ready });

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-claude-'));
	fs.writeFileSync(path.join(dir, 'claude'), CLI, { mode: 0o755 });
	process.env.LOG = path.join(dir, 'log');
	claude = provider(true);
});
afterEach(async () => {
	claude.close!();
	await until(() => log().filter((l) => l === 'end').length === starts());
	delete process.env.LOG;
	fs.rmSync(dir, { recursive: true, force: true });
});

describe('a Claude that stays up', () => {
	it('gives a new question the one that was waiting, and readies another', async () => {
		claude.ready!('Be brief.', dir);
		await until(() => starts() === 1);
		const first = await ask('one').done;
		await until(() => starts() === 2);
		const second = await ask('two').done;
		expect(first.text).toMatch(/: one$/);
		expect(second.text).toMatch(/: two$/);
		expect(second.sessionId).not.toBe(first.sessionId);
	});

	it('goes on with a conversation in the same process', async () => {
		const first = await ask('one').done;
		const second = await ask('two', first.sessionId).done;
		expect(second).toEqual({ text: `${first.text}, two`, sessionId: first.sessionId });
		expect(starts()).toBe(1);
	});

	it('resumes a conversation whose process is gone', async () => {
		const reply = await ask('two', 's-old').done;
		expect(reply.sessionId).toBe('s-old');
		expect(log()[0]).toBe('start resume s-old');
	});

	it('interrupts an answer and keeps the conversation', async () => {
		const first = await ask('one').done;
		const slow = ask('slow', first.sessionId);
		slow.abort();
		await expect(slow.done).rejects.toMatchObject({ code: 'aborted' });
		await slow.exited;
		const next = await ask('two', first.sessionId).done;
		expect(next.text).toBe(`${first.text}, slow, two`);
		expect(log()).toEqual(['start new', 'interrupt']);
	});

	it('ends one that does not stop when interrupted', async () => {
		const stuck = ask('stuck');
		stuck.abort();
		await expect(stuck.done).rejects.toMatchObject({ code: 'aborted' });
		await stuck.exited;
		await until(() => log().includes('end'));
	});

	it('reports an error and starts over', async () => {
		const first = await ask('one').done;
		await expect(ask('limit', first.sessionId).done).rejects.toMatchObject({ code: 'limit' });
		await until(() => log().includes('end'));
		await ask('two', first.sessionId).done;
		expect(log().at(-1)).toBe(`start resume ${first.sessionId}`);
	});

	it('keeps an answer that is coming in when it closes', async () => {
		claude.ready!('Be brief.', dir);
		await until(() => starts() === 1);
		const run = ask('one');
		claude.close!();
		expect((await run.done).text).toMatch(/: one$/);
	});

	it('starts nothing ahead of a question when that is turned off', async () => {
		claude = provider(false);
		claude.ready!('Be brief.', dir);
		await ask('one').done;
		expect(starts()).toBe(1);
	});
});
