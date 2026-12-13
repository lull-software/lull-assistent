/** "14:05" (or "2:05 PM") today, "Mon 14:05" this week, "3 Dec 14:05" before that. */
export function when(ms: number, now = Date.now()): string {
	const d = new Date(ms);
	const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	const today = new Date(now);
	if (d.toDateString() === today.toDateString()) return time;
	if (now - ms < 6 * 86_400_000) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
	return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

export type Block = { kind: 'title' | 'p' | 'item' | 'draft'; text: string };

/**
 * Just enough Markdown for an idea note: a title, paragraphs and bullets, as plain text. A fenced
 * block is a draft to copy, such as an email, kept as written.
 */
export function blocks(markdown: string): Block[] {
	const out: Block[] = [];
	let draft: string[] | null = null;
	const endDraft = () => {
		const text = draft!.join('\n').replace(/^\n+|\s+$/g, '');
		if (text) out.push({ kind: 'draft', text });
		draft = null;
	};
	for (const raw of markdown.split('\n')) {
		if (/^\s*```/.test(raw)) {
			if (draft) endDraft();
			else draft = [];
			continue;
		}
		if (draft) {
			draft.push(raw);
			continue;
		}
		const line = raw.trim();
		if (!line) continue;
		const strip = (s: string) => s.replace(/\*\*|__|`/g, '');
		if (/^#{1,6}\s/.test(line))
			out.push({ kind: 'title', text: strip(line.replace(/^#+\s+/, '')) });
		else if (/^([-*]|\d+\.)\s/.test(line))
			out.push({ kind: 'item', text: strip(line.replace(/^([-*]|\d+\.)\s+/, '')) });
		else out.push({ kind: 'p', text: strip(line) });
	}
	if (draft) endDraft();
	return out;
}
