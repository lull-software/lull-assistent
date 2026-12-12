import fs from 'node:fs';
import path from 'node:path';
import type { TurnRecord } from '../core/types.ts';

// Finished requests only, one JSON object per line. Ambient speech is never written anywhere.

export function createHistory(file: string, size: () => number) {
	let turns: TurnRecord[] = [];
	let lines = 0;
	try {
		const all = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
		lines = all.length;
		for (const line of all.slice(-Math.max(size(), 1))) {
			try {
				turns.push(JSON.parse(line) as TurnRecord);
			} catch {}
		}
	} catch {}

	return {
		add(turn: TurnRecord) {
			const keep = size();
			if (keep <= 0) {
				turns = [];
				return;
			}
			turns.push(turn);
			if (turns.length > keep) turns = turns.slice(-keep);
			fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
			fs.appendFileSync(file, JSON.stringify(turn) + '\n', { mode: 0o600 });
			// Trim the file once it is a fifth over the limit, so it never grows without bound.
			if (++lines > keep * 1.2) {
				const tmp = `${file}.tmp`;
				fs.writeFileSync(tmp, turns.map((t) => JSON.stringify(t)).join('\n') + '\n', {
					mode: 0o600
				});
				fs.renameSync(tmp, file);
				lines = turns.length;
			}
		},
		/** The newest turns, newest last. */
		list(limit = 50): TurnRecord[] {
			return turns.slice(-limit);
		},
		clear() {
			turns = [];
			lines = 0;
			fs.rmSync(file, { force: true });
		}
	};
}
