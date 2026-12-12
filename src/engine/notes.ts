import fs from 'node:fs';
import path from 'node:path';
import type { Turn } from '../core/types.ts';

// Ideas become Markdown notes with YAML frontmatter, readable by Lull, Obsidian or any editor.
// A conversation keeps one note: a follow-up ("and it should also ...") rewrites the same file.

interface Open {
	file: string;
	created: number;
	heard: string[];
}

export function createNotes(dirOf: () => string) {
	const open = new Map<string, Open>();

	return {
		/** Writes the note for a finished idea turn. Returns its path, or null for other turns. */
		save(turn: Turn): string | null {
			if (turn.route !== 'idea' || turn.status === 'cancelled') return null;
			const dir = dirOf();
			let note = open.get(turn.conversationId);
			const said = turn.request ?? turn.heard;
			const body =
				turn.status === 'done' && turn.reply.trim()
					? withTitle(turn.reply.trim())
					: // The provider failed: keep the user's words, so no idea is ever lost.
						`# ${title(said)}\n\n${said}\n`;
			if (!note || !fs.existsSync(note.file)) {
				const created = turn.startedAt;
				fs.mkdirSync(dir, { recursive: true });
				note = { file: freeName(dir, `${stamp(created)} ${fileTitle(body)}`), created, heard: [] };
				open.set(turn.conversationId, note);
			}
			note.heard.push(said);
			const front = [
				'---',
				`created: ${localIso(note.created)}`,
				`updated: ${localIso(turn.endedAt ?? turn.startedAt)}`,
				'source: lull-assistent',
				`provider: ${turn.provider}`,
				...(turn.status === 'failed'
					? [`error: ${JSON.stringify(turn.error?.code ?? 'failed')}`]
					: []),
				'heard:',
				...note.heard.map((h) => `  - ${JSON.stringify(h)}`),
				'---',
				''
			].join('\n');
			const tmp = `${note.file}.tmp`;
			fs.writeFileSync(tmp, `${front}\n${body.trimEnd()}\n`);
			fs.renameSync(tmp, note.file);
			return note.file;
		},
		/** Forgets which file a conversation writes to, e.g. when the folder setting changes. */
		reset() {
			open.clear();
		}
	};
}

function withTitle(markdown: string): string {
	return /^#\s/.test(markdown) ? markdown : `# Idea\n\n${markdown}`;
}

function title(said: string): string {
	const w = said.split(/\s+/).filter(Boolean);
	return w.length
		? w
				.slice(0, 8)
				.join(' ')
				.replace(/[.,!?;:]+$/, '')
		: 'Idea';
}

/** The note's heading as a safe file name. */
function fileTitle(markdown: string): string {
	const heading = /^#\s+(.+)$/m.exec(markdown)?.[1] ?? 'Idea';
	const safe = heading
		.replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 60)
		.trim();
	return safe || 'Idea';
}

function freeName(dir: string, base: string): string {
	for (let i = 1; ; i++) {
		const file = path.join(dir, `${i === 1 ? base : `${base} ${i}`}.md`);
		if (!fs.existsSync(file)) return file;
	}
}

const pad = (n: number) => String(n).padStart(2, '0');

function stamp(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** ISO 8601 in local time with the offset, as people read it in the note. */
export function localIso(ms: number): string {
	const d = new Date(ms);
	const off = -d.getTimezoneOffset();
	const sign = off >= 0 ? '+' : '-';
	const abs = Math.abs(off);
	return (
		`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T` +
		`${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
		`${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
	);
}
