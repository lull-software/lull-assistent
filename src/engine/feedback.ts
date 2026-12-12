import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Sound } from '../core/machine.ts';
import type { ProviderId, TurnRecord } from '../core/types.ts';
import { encodeWav } from './audio.ts';
import { onPath } from './proc.ts';

// Short tones instead of speech: a chime when Lull starts listening, another when the answer
// is in. They are generated once into the cache, so nothing ships as a binary asset.

const RATE = 24_000;

/** Notes as [frequency Hz, start s, length s]. */
const TONES: Record<Sound, [number, number, number][]> = {
	wake: [
		[659.25, 0, 0.09],
		[987.77, 0.08, 0.16]
	],
	done: [
		[880, 0, 0.12],
		[1318.5, 0.1, 0.3]
	],
	cancel: [
		[783.99, 0, 0.09],
		[523.25, 0.08, 0.18]
	],
	error: [
		[392, 0, 0.12],
		[311.13, 0.14, 0.22]
	]
};

function render(notes: [number, number, number][]): Float32Array {
	const length = Math.max(...notes.map(([, start, len]) => start + len)) + 0.05;
	const out = new Float32Array(Math.ceil(length * RATE));
	for (const [freq, start, len] of notes) {
		const from = Math.floor(start * RATE);
		const count = Math.floor(len * RATE);
		for (let i = 0; i < count; i++) {
			const t = i / RATE;
			// A soft attack and an exponential fade, with one quiet overtone: a small bell.
			const env = Math.min(1, t / 0.006) * Math.exp((-5 * t) / len);
			const wave = Math.sin(2 * Math.PI * freq * t) + 0.25 * Math.sin(4 * Math.PI * freq * t);
			out[from + i]! += 0.22 * env * wave;
		}
	}
	return out;
}

const NAMES: Record<ProviderId, string> = {
	claude: 'Claude',
	codex: 'Codex',
	antigravity: 'Antigravity'
};

export function createFeedback(
	dir: string,
	enabled: () => { sounds: boolean; notifications: boolean }
) {
	const player = onPath('pw-play')
		? (f: string) => ['pw-play', ['--volume', '0.7', f]] as const
		: onPath('paplay')
			? (f: string) => ['paplay', [f]] as const
			: onPath('aplay')
				? (f: string) => ['aplay', ['-q', f]] as const
				: null;
	const notifier = onPath('notify-send');

	const file = (sound: Sound) => {
		const f = path.join(dir, `${sound}.wav`);
		if (!fs.existsSync(f)) {
			fs.mkdirSync(dir, { recursive: true });
			fs.writeFileSync(f, encodeWav(render(TONES[sound]), RATE));
		}
		return f;
	};

	const run = (command: string, args: readonly string[]) => {
		const child = spawn(command, args, { stdio: 'ignore', detached: true });
		child.on('error', () => {});
		child.unref();
	};

	return {
		play(sound: Sound) {
			if (!enabled().sounds || !player) return;
			const [command, args] = player(file(sound));
			run(command, args);
		},
		/** Shows the answer, the saved idea or what went wrong. Cancelled turns stay quiet. */
		notify(turn: TurnRecord) {
			if (!enabled().notifications || !notifier || turn.status === 'cancelled') return;
			const message = notification(turn);
			if (!message) return;
			run(notifier, [
				'--app-name=Lull',
				`--urgency=${turn.status === 'failed' ? 'normal' : 'low'}`,
				escape(message.title),
				escape(message.body)
			]);
		}
	};
}

export function notification(turn: TurnRecord): { title: string; body: string } | null {
	const name = NAMES[turn.provider];
	if (turn.status === 'done') {
		if (turn.route === 'idea') {
			const heading = /^#\s+(.+)$/m.exec(turn.reply)?.[1] ?? 'Idea';
			return { title: 'Idea saved', body: heading };
		}
		return { title: 'Lull', body: clip(turn.reply, 600) };
	}
	if (turn.status !== 'failed' || !turn.error) return null;
	const reason: Record<string, string> = {
		limit: `${name} hit its usage limit.`,
		not_signed_in: `Sign in to ${name} first.`,
		not_installed: `${name} is not installed.`,
		session_lost: `${name} lost the conversation. Ask again.`,
		timeout: `${name} took too long.`
	};
	const why = reason[turn.error.code] ?? `${name} failed: ${clip(turn.error.message, 200)}`;
	if (turn.route === 'idea' && turn.note) {
		return { title: 'Idea saved without an answer', body: `${why} Your words are in the note.` };
	}
	return { title: 'Lull could not answer', body: why };
}

function clip(text: string, max: number): string {
	const t = text.trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Notification daemons read a little HTML; provider text must not become markup. */
function escape(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
