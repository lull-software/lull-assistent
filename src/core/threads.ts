import type { T3Thread } from './protocol.ts';

export const waitsForYou = (t: T3Thread): boolean =>
	t.waitingForInput || (!t.settled && !t.snoozed && t.status !== 'running');

export function threadState(t: T3Thread): string {
	if (t.waitingForInput) return 'Has a question';
	if (t.status === 'running') return 'Working';
	if (t.status === 'failed') return 'Failed';
	if (t.status === 'interrupted') return 'Stopped';
	if (t.settled) return 'Done';
	return t.snoozed ? 'Snoozed' : 'Your turn';
}
