import type { ProviderId, Turn, TurnRecord } from './types.ts';

// What the user reads about a turn, shared by the notifications and the app.

export const PROVIDER_NAMES: Record<ProviderId, string> = {
	claude: 'Claude',
	codex: 'Codex',
	antigravity: 'Antigravity'
};

/** Why a turn failed, in a sentence the user can act on. */
export function failureReason(turn: Turn): string {
	const name = PROVIDER_NAMES[turn.provider];
	const reason: Record<string, string> = {
		limit: `${name} hit its usage limit.`,
		not_signed_in: `Sign in to ${name} first.`,
		not_installed: `${name} is not installed.`,
		session_lost: `${name} lost the conversation. Ask again.`,
		timeout: `${name} took too long.`
	};
	const code = turn.error?.code ?? 'failed';
	return reason[code] ?? `${name} failed: ${clip(turn.error?.message ?? 'unknown error', 200)}`;
}

/** The heading of an idea note, or null. */
export function noteTitle(markdown: string): string | null {
	return /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? null;
}

export function notification(turn: TurnRecord): { title: string; body: string } | null {
	if (turn.status === 'done') {
		if (turn.route === 'idea')
			return { title: 'Idea saved', body: noteTitle(turn.reply) ?? 'Idea' };
		return { title: 'Sail', body: clip(turn.reply, 600) };
	}
	if (turn.status !== 'failed' || !turn.error) return null;
	const why = failureReason(turn);
	if (turn.route === 'idea' && turn.note) {
		return { title: 'Idea saved without an answer', body: `${why} Your words are in the note.` };
	}
	return { title: 'Sail could not answer', body: why };
}

export function clip(text: string, max: number): string {
	const t = text.trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
