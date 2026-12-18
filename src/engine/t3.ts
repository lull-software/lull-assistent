import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { connect } from '../client.ts';
import { clip } from '../core/messages.ts';
import type { T3Thread } from '../core/protocol.ts';
import { threadState, waitsForYou } from '../core/threads.ts';
import { LULL_SERVER } from '../core/tools.ts';
import type { Tool } from './mcp.ts';
import { obj, str } from './providers/provider.ts';

// T3 Code tools for Sail's MCP server. They run the `t3` command, which talks to the running
// T3 Code app. `t3` has no command that lists projects, so the projects come from T3 Code's
// database, opened read-only.

export type RunT3 = (args: string[], stdin?: string) => Promise<string>;

export function runT3(command = 't3'): RunT3 {
	return (args, stdin) =>
		new Promise((resolve, reject) => {
			const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
			let stdout = '';
			let stderr = '';
			const timer = setTimeout(() => child.kill(), 60_000);
			child.stdout.on('data', (d) => (stdout += d));
			child.stderr.on('data', (d) => (stderr += d));
			child.on('error', (e: NodeJS.ErrnoException) => {
				clearTimeout(timer);
				reject(new Error(e.code === 'ENOENT' ? 'The t3 command is not installed.' : e.message));
			});
			child.on('close', (code) => {
				clearTimeout(timer);
				if (code === 0) resolve(stdout);
				else reject(new Error(clip(stderr || stdout || `t3 exited with code ${code}.`, 500)));
			});
			child.stdin.on('error', () => {});
			child.stdin.end(stdin ?? '');
		});
}

export interface Project {
	id: string;
	title: string;
	folder: string;
}

export type ReadProjects = () => Promise<Project[]>;
/** The ids of the projects with a thread that changed since an ISO time, most recent first. */
export type ReadActiveProjects = (since: string) => Promise<string[]>;

async function query(sql: string, ...params: string[]) {
	const { DatabaseSync } = await import('node:sqlite');
	const home = process.env.T3CODE_HOME || path.join(os.homedir(), '.t3');
	const db = new DatabaseSync(path.join(home, 'userdata', 'statev2.sqlite'), { readOnly: true });
	try {
		return db.prepare(sql).all(...params);
	} finally {
		db.close();
	}
}

export const readProjects: ReadProjects = async () =>
	(
		await query(
			'select project_id, title, workspace_root from projection_projects ' +
				'where deleted_at is null and archived_at is null order by title'
		)
	).map((r) => ({
		id: String(r.project_id),
		title: String(r.title),
		folder: String(r.workspace_root)
	}));

export const readActiveProjects: ReadActiveProjects = async (since) =>
	(
		await query(
			'select project_id from orchestration_v2_projection_threads ' +
				'where deleted_at is null and archived_at is null and updated_at >= ? ' +
				'group by project_id order by max(updated_at) desc',
			since
		)
	).map((r) => String(r.project_id));

/** A project by its id, its folder or a folder inside it. Only these reach `t3`. */
export function findProject(list: Project[], value: unknown): Project | undefined {
	const v = (str(value) ?? '').trim().replace(/(.)\/+$/, '$1');
	return (
		list.find((p) => p.id === v || p.folder === v) ??
		list
			.filter((p) => v.startsWith(`${p.folder}/`))
			.sort((a, b) => b.folder.length - a.folder.length)[0]
	);
}

/** Thread ids are UUIDs. Anything else could read as a flag. */
function threadId(v: unknown): string {
	const id = (str(v) ?? '').trim();
	if (!/^[0-9a-f]{8}-[0-9a-f-]{4,}$/i.test(id)) throw new Error('thread must be a thread id.');
	return id;
}

function message(v: unknown): string {
	const m = (str(v) ?? '').trim();
	if (!m) throw new Error('message must not be empty.');
	return m;
}

const parse = (text: string) => obj(JSON.parse(text)) ?? {};

const WEEK = 7 * 86_400_000;
const AT_ONCE = 8;

function toThread(raw: unknown, project: string): T3Thread | null {
	const t = obj(raw);
	const id = str(t?.threadId);
	const updatedAt = Date.parse(str(t?.updatedAt) ?? '');
	if (!t || !id || Number.isNaN(updatedAt)) return null;
	const link = str(t.link);
	return {
		id,
		title: str(t.title) || 'Untitled',
		project,
		status: str(t.status) ?? 'unknown',
		waitingForInput: t.waitingForInput === true,
		settled: t.settled === true,
		snoozed: t.snoozed === true,
		updatedAt,
		link: link?.startsWith('https://') ? link : null
	};
}

/**
 * The threads that changed in the last week, newest first. `t3` lists one project at a time and
 * takes most of a second each, so T3 Code's database picks the projects that had a thread change,
 * and they are asked 8 at a time. Every project is asked when the database cannot say.
 */
export async function recentThreads(
	run: RunT3,
	projects: ReadProjects,
	active: ReadActiveProjects,
	now = Date.now()
): Promise<T3Thread[]> {
	const since = now - WEEK;
	const all = await projects().catch((e: Error) => {
		throw new Error(`Could not read the T3 Code projects: ${e.message}`);
	});
	const ids = await active(new Date(since).toISOString()).catch(() => all.map((p) => p.id));
	const asked = ids.flatMap((id) => all.filter((p) => p.id === id));
	const results: PromiseSettledResult<(T3Thread | null)[]>[] = [];
	for (let i = 0; i < asked.length; i += AT_ONCE) {
		const batch = asked.slice(i, i + AT_ONCE).map(async (p) => {
			const out: unknown = JSON.parse(await run(['thread', 'list', '--json', '--project', p.id]));
			return (Array.isArray(out) ? out : []).map((t) => toThread(t, p.title));
		});
		results.push(...(await Promise.allSettled(batch)));
	}
	const failed = results.find((r) => r.status === 'rejected');
	if (failed && results.every((r) => r.status === 'rejected')) throw failed.reason;
	return results
		.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
		.filter((t): t is T3Thread => t !== null && t.updatedAt >= since)
		.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** recentThreads, kept for a minute, so going back and forth between windows runs `t3` once. */
export function createThreadList(
	run: RunT3 = runT3(),
	projects: ReadProjects = readProjects,
	active: ReadActiveProjects = readActiveProjects,
	now: () => number = Date.now
): () => Promise<T3Thread[]> {
	let last: { at: number; list: Promise<T3Thread[]> } | null = null;
	return () => {
		const at = now();
		if (!last || at - last.at > 60_000) {
			const list = recentThreads(run, projects, active, at);
			last = { at, list };
			list.catch(() => {
				if (last?.list === list) last = null;
			});
		}
		return last.list;
	};
}

/** The daemon's `threads`, so a question shares the list that Home keeps. */
export async function daemonThreads(): Promise<T3Thread[]> {
	const client = await connect();
	try {
		return await client.call('threads');
	} finally {
		client.close();
	}
}

export function t3Tools(
	run: RunT3 = runT3(),
	projects: ReadProjects = readProjects,
	recent: () => Promise<T3Thread[]> = daemonThreads
): Tool[] {
	async function list(): Promise<Project[]> {
		try {
			return await projects();
		} catch (e) {
			throw new Error(`Could not read the T3 Code projects: ${(e as Error).message}`);
		}
	}
	async function project(value: unknown): Promise<Project> {
		const found = findProject(await list(), value);
		if (!found) throw new Error('No T3 Code project has that folder. t3_projects lists them.');
		return found;
	}
	const readOnly = { readOnlyHint: true };
	const projectArg = { type: 'string', description: 'The folder t3_projects gives.' };
	const threadArg = { type: 'string', description: 'The thread id t3_threads gives.' };

	return [
		{
			name: 't3_projects',
			description: "Lists the user's T3 Code projects: the title and the folder of each.",
			inputSchema: { type: 'object', properties: {} },
			annotations: readOnly,
			async call() {
				const all = await list();
				return [`${all.length} projects:`, ...all.map((p) => `${p.title}: ${p.folder}`)].join('\n');
			}
		},
		{
			name: 't3_recent',
			description:
				"Lists the user's T3 Code threads of the last week in every project: first those that " +
				'wait for the user, then the rest, newest first. Title, project, state, updated, id.',
			inputSchema: { type: 'object', properties: {} },
			annotations: readOnly,
			async call() {
				const all = await recent();
				const line = (t: T3Thread) =>
					[t.title, t.project, threadState(t), new Date(t.updatedAt).toISOString(), t.id].join(
						' | '
					);
				const waiting = all.filter(waitsForYou);
				const rest = all.filter((t) => !waitsForYou(t));
				return [
					`${waiting.length} wait for the user:`,
					...waiting.slice(0, 20).map(line),
					`${rest.length} more changed this week:`,
					...rest.slice(0, 10).map(line)
				].join('\n');
			}
		},
		{
			name: 't3_threads',
			description: "Lists a T3 Code project's threads, newest first: title, id, status, updated.",
			inputSchema: { type: 'object', properties: { project: projectArg }, required: ['project'] },
			annotations: readOnly,
			async call(args) {
				const { id } = await project(args.project);
				const out: unknown = JSON.parse(await run(['thread', 'list', '--json', '--project', id]));
				const threads = (Array.isArray(out) ? out : []).map((t) => obj(t) ?? {}).slice(0, 20);
				const line = (t: Record<string, unknown>) =>
					[t.title, t.threadId, t.settled ? `${t.status}, settled` : t.status, t.updatedAt]
						.map(String)
						.join(' | ');
				return threads.map(line).join('\n') || 'No threads.';
			}
		},
		{
			name: 't3_thread',
			description: 'Reads a T3 Code thread: its status and its latest messages.',
			inputSchema: {
				type: 'object',
				properties: {
					thread: threadArg,
					messages: { type: 'number', description: 'How many of the latest messages, 1 to 20.' }
				},
				required: ['thread']
			},
			annotations: readOnly,
			async call(args) {
				const id = threadId(args.thread);
				const count = Math.min(20, Math.max(1, Math.floor(Number(args.messages)) || 6));
				const j = parse(await run(['thread', 'show', '--json', '--messages', String(count), id]));
				const thread = obj(j.thread) ?? {};
				const messages = (Array.isArray(j.messages) ? j.messages : []).map((m) => obj(m) ?? {});
				return [
					`${str(thread.title)} (${str(thread.status)})`,
					...messages.map((m) => `${str(m.role)}: ${clip(str(m.text) ?? '', 1500)}`)
				].join('\n\n');
			}
		},
		{
			name: 't3_start_thread',
			description:
				'Starts a T3 Code thread: a coding agent that works on the message in the project ' +
				'folder. The user may be asked first.',
			inputSchema: {
				type: 'object',
				properties: {
					project: projectArg,
					message: {
						type: 'string',
						description: 'The task, as a clear instruction for the agent.'
					}
				},
				required: ['project', 'message']
			},
			async call(args) {
				const text = message(args.message);
				const { id, title } = await project(args.project);
				const j = parse(
					await run(['thread', 'start', '--json', '--generate-title', id, '-'], text)
				);
				return `Started a thread in ${title}: ${str(j.threadId) ?? 'no id'}.`;
			}
		},
		{
			name: 't3_send_message',
			description:
				'Sends a message to a T3 Code thread. A busy thread gets it as its next turn. The user ' +
				'may be asked first.',
			inputSchema: {
				type: 'object',
				properties: { thread: threadArg, message: { type: 'string' } },
				required: ['thread', 'message']
			},
			async call(args) {
				await run(['thread', 'send', '--json', threadId(args.thread), '-'], message(args.message));
				return 'Sent.';
			}
		}
	];
}

const START = `mcp__${LULL_SERVER}__t3_start_thread`;
const SEND = `mcp__${LULL_SERVER}__t3_send_message`;

/**
 * The question for a T3 tool that changes something, with the names T3 Code shows, so the
 * user approves what will happen. Null for any other tool.
 */
export async function describeT3(
	name: string,
	input: Record<string, unknown>,
	run: RunT3 = runT3(),
	projects: ReadProjects = readProjects
): Promise<{ title: string; detail: string } | null> {
	const detail = clip(str(input.message) ?? '', 2000);
	if (name === START) {
		const found = await projects().then(
			(list) => findProject(list, input.project),
			() => null
		);
		const where = clip(found?.title ?? str(input.project) ?? 'a project', 200);
		return { title: `Start a T3 Code thread in ${where}`, detail };
	}
	if (name === SEND) {
		const title = await Promise.resolve()
			.then(() => run(['thread', 'show', '--json', '--messages', '1', threadId(input.thread)]))
			.then((out) => str(obj(parse(out).thread)?.title))
			.catch(() => null);
		return {
			title: title
				? `Send a message to the T3 Code thread "${clip(title, 200)}"`
				: 'Send a message to a T3 Code thread',
			detail
		};
	}
	return null;
}
