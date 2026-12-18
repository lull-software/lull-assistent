import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { antigravityArgs, antigravityParser } from '../src/engine/providers/antigravity.ts';
import { claudeArgs, claudeParser } from '../src/engine/providers/claude.ts';
import { codexArgs, codexParser, codexStdin } from '../src/engine/providers/codex.ts';
import { ProviderError, runCli, type StreamParser } from '../src/engine/providers/provider.ts';
import type { Exit } from '../src/engine/proc.ts';

// Event shapes copied from real runs of claude 2.1.346, codex 0.177.3 and agy 1.5.24,
// trimmed to the fields the parsers read.

const exit = (code: number, stderr = ''): Exit => ({ code, signal: null, stderr });

function feed(parser: StreamParser, lines: object[]) {
	for (const l of lines) parser.event(l as Record<string, unknown>);
	return parser;
}

const request = {
	prompt: 'what is the boiling point of water',
	instructions: 'Be brief.',
	cwd: '/tmp'
};

describe('claude', () => {
	const stream = [
		{ type: 'system', subtype: 'init', session_id: 's-1', model: 'claude-sonnet-5-5' },
		{ type: 'stream_event', event: { type: 'message_start' }, session_id: 's-1' },
		{
			type: 'stream_event',
			event: {
				type: 'content_block_delta',
				index: 0,
				delta: { type: 'thinking_delta', thinking: '' }
			}
		},
		{
			type: 'stream_event',
			event: {
				type: 'content_block_delta',
				index: 1,
				delta: { type: 'text_delta', text: '100 °C' }
			}
		},
		{
			type: 'stream_event',
			event: {
				type: 'content_block_delta',
				index: 1,
				delta: { type: 'text_delta', text: ' at sea level.' }
			}
		},
		{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed' } },
		{
			type: 'result',
			subtype: 'success',
			is_error: false,
			result: '100 °C at sea level.',
			session_id: 's-1'
		}
	];

	it('tells which tools Claude uses, as it starts each one', () => {
		// From claude 2.1.352 turning on a stand-in lamp, ids replaced.
		const used: string[] = [];
		const parser = feed(
			claudeParser(null, (name) => used.push(name)),
			[
				{ type: 'stream_event', event: { type: 'message_start' } },
				{
					type: 'stream_event',
					event: {
						type: 'content_block_start',
						index: 0,
						content_block: { type: 'tool_use', id: 'toolu_0', name: 'mcp__home__lamp', input: {} }
					}
				},
				{ type: 'stream_event', event: { type: 'message_start' } },
				{
					type: 'stream_event',
					event: {
						type: 'content_block_start',
						index: 0,
						content_block: { type: 'text', text: '' }
					}
				},
				{
					type: 'stream_event',
					event: {
						type: 'content_block_delta',
						index: 0,
						delta: { type: 'text_delta', text: '✓ Turned the desk lamp on.' }
					}
				}
			]
		);
		expect(used).toEqual(['mcp__home__lamp']);
		expect(parser.text()).toBe('✓ Turned the desk lamp on.');
	});

	it('streams the text and returns the final answer with the session', () => {
		const parser = feed(claudeParser(null), stream.slice(0, 5));
		expect(parser.text()).toBe('100 °C at sea level.');
		expect(parser.answer()).toBeNull();
		feed(parser, stream.slice(5));
		expect(parser.answer()).toEqual({ text: '100 °C at sea level.', sessionId: 's-1' });
		expect(parser.finish(exit(0))).toEqual({ text: '100 °C at sea level.', sessionId: 's-1' });
	});

	it('reports a lost session', () => {
		const parser = feed(claudeParser('gone'), [
			{
				type: 'result',
				subtype: 'error_during_execution',
				is_error: true,
				num_turns: 0,
				session_id: 'gone'
			}
		]);
		const result = parser.finish(exit(1, 'No conversation found with session ID: gone\n'));
		expect(result).toBeInstanceOf(ProviderError);
		expect((result as ProviderError).code).toBe('session_lost');
	});

	it('tells a sign-in problem and a usage limit apart', () => {
		const signedOut = claudeParser(null).finish(exit(1, 'Invalid API key · Please run /login'));
		expect((signedOut as ProviderError).code).toBe('not_signed_in');
		const limit = feed(claudeParser(null), [
			{ type: 'result', is_error: true, result: "You've hit your usage limit · resets 6pm" }
		]).finish(exit(1));
		expect((limit as ProviderError).code).toBe('limit');
	});

	it('reports a lost conversation from a resume in stream-json mode', () => {
		// Claude Code 2.1.352 with --input-format stream-json, after the first message.
		const lost = feed(claudeParser('s-gone'), [
			{
				type: 'result',
				subtype: 'error_during_execution',
				is_error: true,
				session_id: 's-gone',
				errors: ['No conversation found with session ID: s-gone']
			}
		]).finish(exit(0));
		expect((lost as ProviderError).code).toBe('session_lost');
	});

	it('only offers the configured tools and resumes when asked', () => {
		const options = { command: 'claude', model: 'sonnet', tools: ['WebSearch', 'WebFetch'] };
		const fresh = claudeArgs(options, { ...request, resume: null });
		expect(fresh).toContain('--restricted');
		expect(fresh[fresh.indexOf('--input-format') + 1]).toBe('stream-json');
		expect(fresh).toContain('--disable-slash-commands');
		expect(fresh[fresh.indexOf('--tools') + 1]).toBe('WebSearch,WebFetch');
		expect(fresh).not.toContain('--resume');
		expect(fresh).not.toContain(request.prompt);
		const resumed = claudeArgs(options, { ...request, resume: 's-1' });
		expect(resumed.slice(-2)).toEqual(['--resume', 's-1']);
	});
});

describe('codex', () => {
	it('returns the last agent message and the thread id', () => {
		const parser = feed(codexParser(), [
			{ type: 'thread.started', thread_id: 't-1' },
			{ type: 'turn.started' },
			{ type: 'item.completed', item: { id: 'item_0', type: 'reasoning', text: 'thinking' } },
			{ type: 'item.completed', item: { id: 'item_1', type: 'agent_message', text: 'Canberra.' } },
			{ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 3 } }
		]);
		expect(parser.text()).toBe('Canberra.');
		expect(parser.answer()).toEqual({ text: 'Canberra.', sessionId: 't-1' });
		expect(parser.finish(exit(0))).toEqual({ text: 'Canberra.', sessionId: 't-1' });
	});

	it('reports a usage limit', () => {
		const message = 'You’ve hit your usage limit. Upgrade to Plus to continue using Codex.';
		const parser = feed(codexParser(), [
			{ type: 'thread.started', thread_id: 't-1' },
			{ type: 'turn.started' },
			{ type: 'error', message },
			{ type: 'turn.failed', error: { message } }
		]);
		const result = parser.finish(exit(1));
		expect((result as ProviderError).code).toBe('limit');
		expect((result as ProviderError).message).toBe(message);
	});

	it('reports a lost thread', () => {
		const stderr =
			'Error: thread/resume: thread/resume failed: no rollout found for thread id t-9 (code -32600)';
		const result = codexParser().finish(exit(1, stderr));
		expect((result as ProviderError).code).toBe('session_lost');
	});

	it('puts the instructions in the first turn only and keeps the sandbox read-only', () => {
		const options = { command: 'codex', model: null };
		expect(codexArgs(options, { ...request, resume: null })).toEqual([
			'exec',
			'--json',
			'--skip-git-repo-check',
			'-c',
			'approval_policy="never"',
			'-c',
			'sandbox_mode="read-only"',
			'-'
		]);
		expect(codexArgs(options, { ...request, resume: 't-1' }).slice(0, 2)).toEqual([
			'exec',
			'resume'
		]);
		expect(codexArgs(options, { ...request, resume: 't-1' }).slice(-2)).toEqual(['t-1', '-']);
		expect(codexStdin({ ...request, resume: null })).toContain('Be brief.');
		expect(codexStdin({ ...request, resume: 't-1' })).toBe(request.prompt);
	});
});

describe('antigravity', () => {
	it('returns the response and the conversation id', () => {
		const parser = feed(antigravityParser(), [
			{ event: 'init', conversation_id: 'c-1', init: { cwd: '/tmp' } },
			{
				event: 'step_update',
				step_update: { step_index: 0, state: 'DONE', step_type: 'user_input' }
			},
			{
				event: 'result',
				result: { conversation_id: 'c-1', status: 'SUCCESS', response: 'Canberra.' }
			}
		]);
		expect(parser.answer()).toEqual({ text: 'Canberra.', sessionId: 'c-1' });
		expect(parser.finish(exit(0))).toEqual({ text: 'Canberra.', sessionId: 'c-1' });
	});

	it('reports an exhausted quota and a lost conversation', () => {
		const quota = feed(antigravityParser(), [
			{
				event: 'result',
				result: {
					status: 'ERROR',
					response: '',
					error:
						'Individual quota reached. Please upgrade your subscription to increase your limits.'
				}
			}
		]).finish(exit(3));
		expect((quota as ProviderError).code).toBe('limit');
		const lost = feed(antigravityParser(), [
			{ event: 'result', result: { status: 'ERROR', error: 'conversation "c-9" not found' } }
		]).finish(exit(1));
		expect((lost as ProviderError).code).toBe('session_lost');
	});

	it('attaches the prompt to the flag so it cannot be read as an option', () => {
		const args = antigravityArgs(
			{ command: 'agy', model: null },
			{ ...request, prompt: '-v', resume: 'c-1' }
		);
		expect(args.at(-1)).toBe('--print=-v');
		expect(args).toContain('--sandbox');
		expect(args).not.toContain('--dangerously-skip-permissions');
	});
});

describe('a provider CLI', () => {
	it('answers as soon as it reports the answer, while it is still tidying up', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-cli-'));
		const cli = path.join(dir, 'slow-exit');
		fs.writeFileSync(
			cli,
			'#!/bin/sh\necho \'{"type":"result","is_error":false,"result":"Hi.","session_id":"s"}\'\nsleep 1\n',
			{ mode: 0o755 }
		);
		try {
			const start = performance.now();
			const run = runCli(
				{ label: 'Slow', command: cli },
				[],
				null,
				dir,
				claudeParser(null),
				() => {}
			);
			expect(await run.done).toEqual({ text: 'Hi.', sessionId: 's' });
			const answered = performance.now() - start;
			await run.exited;
			expect(answered).toBeLessThan(700);
			expect(performance.now() - start).toBeGreaterThan(900);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});
