import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/core/config.ts';
import type { T3Thread } from '../src/core/protocol.ts';
import { threadState, waitsForYou } from '../src/core/threads.ts';
import { T3_READ_TOOLS, allowedTools } from '../src/core/tools.ts';
import { approveTool } from '../src/engine/mcp.ts';
import { claudeArgs, mcpConfig } from '../src/engine/providers/claude.ts';
import {
	createThreadList,
	describeT3,
	findProject,
	recentThreads,
	runT3,
	t3Tools,
	type Project,
	type RunT3
} from '../src/engine/t3.ts';

const PROJECTS: Project[] = [
	{ id: '11111111-1111-4111-8111-111111111111', title: 'App', folder: '/home/you/code/app' },
	{ id: '22222222-2222-4222-8222-222222222222', title: 'Site', folder: '/home/you/code/app/site' }
];
const THREAD = '33333333-3333-4333-8333-333333333333';

function fakeT3(outputs: Record<string, unknown> = {}) {
	const calls: { args: string[]; stdin: string | undefined }[] = [];
	const run: RunT3 = async (args, stdin) => {
		calls.push({ args, stdin });
		const out = outputs[args.slice(0, 2).join(' ')];
		if (out instanceof Error) throw out;
		return JSON.stringify(out ?? {});
	};
	return { run, calls };
}

const tools = (run: RunT3, projects = async () => PROJECTS) =>
	Object.fromEntries(t3Tools(run, projects).map((t) => [t.name, t]));

describe('T3 Code tools', () => {
	it('finds a project by id, folder or a folder inside it, and nothing else', () => {
		expect(findProject(PROJECTS, PROJECTS[0]!.id)?.title).toBe('App');
		expect(findProject(PROJECTS, '/home/you/code/app/')?.title).toBe('App');
		expect(findProject(PROJECTS, '/home/you/code/app/src')?.title).toBe('App');
		expect(findProject(PROJECTS, '/home/you/code/app/site/pages')?.title).toBe('Site');
		expect(findProject(PROJECTS, '/home/you/code/apples')).toBeUndefined();
		expect(findProject(PROJECTS, '--help')).toBeUndefined();
		expect(findProject(PROJECTS, 7)).toBeUndefined();
	});

	it('lists projects, and says so when T3 Code cannot be read', async () => {
		const { run } = fakeT3();
		expect(await tools(run).t3_projects!.call({})).toBe(
			'2 projects:\nApp: /home/you/code/app\nSite: /home/you/code/app/site'
		);
		expect(await tools(run, async () => []).t3_projects!.call({})).toBe('0 projects:');
		const broken = tools(run, async () => Promise.reject(new Error('no such table')));
		await expect(broken.t3_projects!.call({})).rejects.toThrow(
			'Could not read the T3 Code projects: no such table'
		);
	});

	it('lists threads of a known project by its id', async () => {
		const thread = (n: number) => ({
			threadId: `t-${n}`,
			title: `Thread ${n}`,
			status: 'completed',
			settled: n === 0,
			updatedAt: '2026-12-12T10:00:00Z'
		});
		const { run, calls } = fakeT3({
			'thread list': Array.from({ length: 25 }, (_, n) => thread(n))
		});
		const out = await tools(run).t3_threads!.call({ project: '/home/you/code/app' });
		expect(calls[0]!.args).toEqual(['thread', 'list', '--json', '--project', PROJECTS[0]!.id]);
		expect(out.split('\n')).toHaveLength(20);
		expect(out.split('\n')[0]).toBe('Thread 0 | t-0 | completed, settled | 2026-12-12T10:00:00Z');
		await expect(tools(run).t3_threads!.call({ project: '/etc' })).rejects.toThrow(
			'No T3 Code project'
		);
		expect(calls).toHaveLength(1);
	});

	it('lists the threads of every project that wait for the user first', async () => {
		const at = Date.parse('2026-12-13T12:00:00Z');
		const thread = (n: number, fields: object) => ({
			id: `t-${n}`,
			title: `Thread ${n}`,
			project: 'App',
			status: 'completed',
			waitingForInput: false,
			settled: true,
			snoozed: false,
			updatedAt: at - n * 60_000,
			link: null,
			...fields
		});
		const all = [
			thread(0, { status: 'running' }),
			thread(1, { waitingForInput: true, status: 'running', project: 'Site' }),
			...Array.from({ length: 25 }, (_, n) => thread(n + 2, { settled: false })),
			...Array.from({ length: 12 }, (_, n) => thread(n + 30, {}))
		];
		const t = t3Tools(
			fakeT3().run,
			async () => PROJECTS,
			async () => all
		);
		const out = (await t.find((x) => x.name === 't3_recent')!.call({})).split('\n');
		expect(out[0]).toBe('26 wait for the user:');
		expect(out[1]).toBe('Thread 1 | Site | Has a question | 2026-12-13T11:59:00.000Z | t-1');
		expect(out[2]).toBe('Thread 2 | App | Your turn | 2026-12-13T11:58:00.000Z | t-2');
		expect(out[21]).toBe('13 more changed this week:');
		expect(out[22]).toBe('Thread 0 | App | Working | 2026-12-13T12:00:00.000Z | t-0');
		expect(out).toHaveLength(32);
	});

	it('reads a thread with a bounded number of messages', async () => {
		const { run, calls } = fakeT3({
			'thread show': {
				thread: { title: 'Fix login', status: 'running' },
				messages: [
					{ role: 'user', text: 'Fix the login.' },
					{ role: 'assistant', text: 'x'.repeat(3000) }
				]
			}
		});
		const t = tools(run).t3_thread!;
		const out = await t.call({ thread: THREAD });
		expect(out).toMatch(/^Fix login \(running\)\n\nuser: Fix the login\.\n\nassistant: x+…$/);
		expect(out.length).toBeLessThan(1600);
		await t.call({ thread: THREAD, messages: 99 });
		await t.call({ thread: THREAD, messages: 0 });
		expect(calls.map((c) => c.args[4])).toEqual(['6', '20', '6']);
		await expect(t.call({ thread: '--help' })).rejects.toThrow('thread must be a thread id');
		expect(calls).toHaveLength(3);
	});

	it('starts a thread and sends a message with the text on stdin, never as an argument', async () => {
		const { run, calls } = fakeT3({ 'thread start': { threadId: THREAD } });
		const t = tools(run);
		const text = '--model x; rm -rf ~ $(whoami)';
		expect(await t.t3_start_thread!.call({ project: '/home/you/code/app', message: text })).toBe(
			`Started a thread in App: ${THREAD}.`
		);
		expect(await t.t3_send_message!.call({ thread: THREAD, message: text })).toBe('Sent.');
		expect(calls).toEqual([
			{
				args: ['thread', 'start', '--json', '--generate-title', PROJECTS[0]!.id, '-'],
				stdin: text
			},
			{ args: ['thread', 'send', '--json', THREAD, '-'], stdin: text }
		]);
	});

	it('refuses a start or a send that could not be what the user approved', async () => {
		const { run, calls } = fakeT3();
		const t = tools(run);
		await expect(t.t3_start_thread!.call({ project: '/tmp', message: 'Hi' })).rejects.toThrow(
			'No T3 Code project'
		);
		await expect(
			t.t3_start_thread!.call({ project: PROJECTS[0]!.id, message: ' ' })
		).rejects.toThrow('message must not be empty');
		await expect(t.t3_send_message!.call({ thread: '-x', message: 'Hi' })).rejects.toThrow(
			'thread must be a thread id'
		);
		expect(calls).toHaveLength(0);
	});

	it('marks exactly the tools that only read', () => {
		const readOnly = t3Tools(fakeT3().run, async () => PROJECTS)
			.filter((t) => t.annotations?.readOnlyHint)
			.map((t) => t.name);
		expect(readOnly).toEqual(T3_READ_TOOLS);
	});

	it('asks with the names T3 Code shows', async () => {
		const { run } = fakeT3({ 'thread show': { thread: { title: 'Fix login' } } });
		const projects = async () => PROJECTS;
		const input = { project: '/home/you/code/app', message: 'Add a dark mode.' };
		expect(await describeT3('mcp__lull__t3_start_thread', input, run, projects)).toEqual({
			title: 'Start a T3 Code thread in App',
			detail: 'Add a dark mode.'
		});
		expect(
			await describeT3(
				'mcp__lull__t3_send_message',
				{ thread: THREAD, message: 'Also tests.' },
				run
			)
		).toEqual({ title: 'Send a message to the T3 Code thread "Fix login"', detail: 'Also tests.' });
		const lost = fakeT3({ 'thread show': new Error('not found') }).run;
		expect(
			(await describeT3('mcp__lull__t3_send_message', { thread: '-x', message: 'Hi' }, lost))?.title
		).toBe('Send a message to a T3 Code thread');
		expect(await describeT3('mcp__mail__send', {}, run)).toBeNull();
	});

	it('puts that question to the user through the approve tool', async () => {
		const asked: object[] = [];
		const { run } = fakeT3();
		const approve = approveTool(
			async (q) => (asked.push(q), { allow: false, reason: 'No.' }),
			async (name, input) => (await describeT3(name, input, run, async () => PROJECTS))!
		);
		const input = { project: '/home/you/code/app', message: 'Add a dark mode.' };
		const reply = await approve.call({ tool_name: 'mcp__lull__t3_start_thread', input });
		expect(JSON.parse(reply)).toEqual({ behavior: 'deny', message: 'No.' });
		expect(asked).toEqual([
			{
				title: 'Start a T3 Code thread in App',
				detail: 'Add a dark mode.',
				tool: 'mcp__lull__t3_start_thread'
			}
		]);
	});

	it('gives Claude the T3 tools only when they are on', () => {
		const on = parseConfig({ tools: { t3: true } }).config.tools;
		const off = parseConfig({}).config.tools;
		expect(off.t3).toBe(false);
		expect(allowedTools(off)).toEqual(['mcp__lull__read_file']);
		expect(allowedTools(on)).toEqual([
			'mcp__lull__read_file',
			'mcp__lull__t3_projects',
			'mcp__lull__t3_recent',
			'mcp__lull__t3_threads',
			'mcp__lull__t3_thread'
		]);
		expect(mcpConfig(on, '/run/x/daemon.sock').mcpServers.lull?.env.LULL_T3).toBe('1');
		const options = { command: 'claude', model: 'sonnet', tools: [] };
		const request = { prompt: 'p', instructions: 'i', cwd: '/tmp', resume: null };
		const args = claudeArgs(options, request, {
			file: 'f',
			allowed: allowedTools(on),
			files: [],
			t3: true,
			desktop: false
		});
		expect(args[args.indexOf('--append-system-prompt') + 1]).toMatch(/T3 Code .*t3_start_thread/);
		expect(args[args.indexOf('--allowedTools') + 1]).toBe(allowedTools(on).join(','));
	});
});

describe('recent T3 Code threads', () => {
	const NOW = Date.parse('2026-12-13T12:00:00Z');
	const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
	const [APP, SITE] = PROJECTS.map((p) => p.id) as [string, string];
	const projects = async () => PROJECTS;

	/** `t3 thread list` that answers each project with its own list, or fails for an Error. */
	function lists(byProject: Record<string, unknown>) {
		const asked: string[] = [];
		const run: RunT3 = async (args) => {
			const id = args[args.indexOf('--project') + 1]!;
			asked.push(id);
			const out = byProject[id] ?? [];
			if (out instanceof Error) throw out;
			return JSON.stringify(out);
		};
		return { run, asked };
	}

	it('lists the last week of threads of the projects that changed, newest first', async () => {
		const { run, asked } = lists({
			[APP]: [
				{
					threadId: 'a1',
					title: 'Fix login',
					status: 'running',
					settled: false,
					waitingForInput: false,
					snoozed: false,
					updatedAt: ago(1),
					link: 'https://app.t3.codes/threads/e/a1'
				},
				{ threadId: 'a2', title: 'Old', status: 'completed', updatedAt: ago(24 * 8) }
			],
			[SITE]: [
				{
					threadId: 's1',
					title: '',
					status: 'completed',
					settled: true,
					updatedAt: ago(3),
					link: 'javascript:alert(1)'
				},
				{ threadId: 's2', title: 'Ask', waitingForInput: true, updatedAt: ago(2) },
				{ threadId: 's3', title: 'No time' },
				{ title: 'No id', updatedAt: ago(1) }
			]
		});
		const active = async (since: string) => {
			expect(since).toBe(ago(24 * 7));
			return [SITE, 'gone', APP];
		};
		const threads = await recentThreads(run, projects, active, NOW);
		expect(asked).toEqual([SITE, APP]);
		expect(threads.map((t) => t.id)).toEqual(['a1', 's2', 's1']);
		expect(threads[0]).toEqual({
			id: 'a1',
			title: 'Fix login',
			project: 'App',
			status: 'running',
			waitingForInput: false,
			settled: false,
			snoozed: false,
			updatedAt: NOW - 3_600_000,
			link: 'https://app.t3.codes/threads/e/a1'
		});
		expect(threads[1]).toMatchObject({ project: 'Site', status: 'unknown', waitingForInput: true });
		expect(threads[2]).toMatchObject({ title: 'Untitled', settled: true, link: null });
	});

	it('asks 8 projects at a time, and every project when the database cannot say', async () => {
		const many = Array.from({ length: 11 }, (_, n) => ({
			id: `p${n}`,
			title: `P${n}`,
			folder: `/p${n}`
		}));
		let running = 0;
		let most = 0;
		const asked: string[] = [];
		const run: RunT3 = async (args) => {
			asked.push(args.at(-1)!);
			most = Math.max(most, ++running);
			await new Promise((r) => setTimeout(r, 1));
			running--;
			return '[]';
		};
		await recentThreads(
			run,
			async () => many,
			async () => ['p3', 'p9'],
			NOW
		);
		expect(asked).toEqual(['p3', 'p9']);
		asked.length = 0;
		const broken = async () => Promise.reject(new Error('no such table'));
		await recentThreads(run, async () => many, broken, NOW);
		expect(asked.sort()).toEqual(many.map((p) => p.id).sort());
		expect(most).toBe(8);
	});

	it('fails only when no project could be listed', async () => {
		const active = async () => [APP, SITE];
		const down = new Error('T3 Code is not running.');
		const some = lists({ [APP]: down, [SITE]: [{ threadId: 's1', updatedAt: ago(1) }] });
		expect((await recentThreads(some.run, projects, active, NOW)).map((t) => t.id)).toEqual(['s1']);
		const none = lists({ [APP]: down, [SITE]: down });
		await expect(recentThreads(none.run, projects, active, NOW)).rejects.toThrow(
			'T3 Code is not running.'
		);
		const missing = async () => Promise.reject(new Error('unable to open database file'));
		await expect(recentThreads(none.run, missing, active, NOW)).rejects.toThrow(
			'Could not read the T3 Code projects: unable to open database file'
		);
	});

	it('keeps the list for a minute, and never keeps a failure', async () => {
		let now = NOW;
		let fail = false;
		let calls = 0;
		const run: RunT3 = async () => {
			calls++;
			if (fail) throw new Error('down');
			return JSON.stringify([{ threadId: 'a1', updatedAt: ago(1) }]);
		};
		const list = createThreadList(
			run,
			projects,
			async () => [APP],
			() => now
		);
		await Promise.all([list(), list()]);
		now += 60_000;
		await list();
		expect(calls).toBe(1);
		now += 1;
		fail = true;
		await expect(list()).rejects.toThrow('down');
		fail = false;
		expect(await list()).toHaveLength(1);
		expect(calls).toBe(3);
	});
});

describe('where a T3 Code thread stands', () => {
	const thread = (fields: Partial<T3Thread>): T3Thread => ({
		id: 't',
		title: 'T',
		project: 'App',
		status: 'completed',
		waitingForInput: false,
		settled: false,
		snoozed: false,
		updatedAt: 0,
		link: null,
		...fields
	});
	const cases: [Partial<T3Thread>, boolean, string][] = [
		[{ status: 'running', waitingForInput: true }, true, 'Has a question'],
		[{ status: 'running' }, false, 'Working'],
		[{ status: 'completed' }, true, 'Your turn'],
		[{ status: 'idle' }, true, 'Your turn'],
		[{ status: 'failed' }, true, 'Failed'],
		[{ status: 'interrupted' }, true, 'Stopped'],
		[{ status: 'completed', settled: true }, false, 'Done'],
		[{ status: 'completed', snoozed: true }, false, 'Snoozed']
	];
	it.each(cases)('%o waits for you: %s, reads %s', (fields, waits, words) => {
		expect(waitsForYou(thread(fields))).toBe(waits);
		expect(threadState(thread(fields))).toBe(words);
	});
});

describe('runT3', () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-t3-'));
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
	const script = (name: string, body: string) => {
		const file = path.join(dir, name);
		fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
		return file;
	};

	it('passes each argument as one word and the message on stdin', async () => {
		const log = path.join(dir, 'log');
		const t3 = script(
			'ok',
			`for a in "$@"; do printf '%s\\n' "$a" >> "${log}"; done; cat > "${log}.in"; echo '{"ok":1}'`
		);
		const out = await runT3(t3)(['thread', 'send', 'a b', '$(x)', '-'], 'Hello\nthere');
		expect(out.trim()).toBe('{"ok":1}');
		expect(fs.readFileSync(log, 'utf8')).toBe('thread\nsend\na b\n$(x)\n-\n');
		expect(fs.readFileSync(`${log}.in`, 'utf8')).toBe('Hello\nthere');
	});

	it("reports t3's error, and a missing t3", async () => {
		const t3 = script('fail', 'echo "Thread not found." >&2; exit 1');
		await expect(runT3(t3)(['thread', 'show', 'x'])).rejects.toThrow('Thread not found.');
		await expect(runT3(path.join(dir, 'missing'))([])).rejects.toThrow(
			'The t3 command is not installed.'
		);
	});
});
