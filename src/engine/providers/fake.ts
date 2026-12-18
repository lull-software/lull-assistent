import { ProviderError, type Provider } from './provider.ts';

/**
 * Answers without a network or a subscription, for tests and replays.
 * A request that contains "fail" fails; "limit" fails as a usage limit.
 */
export function fakeProvider(delayMs = 30): Provider {
	let sessions = 0;
	return {
		id: 'claude',
		label: 'Fake',
		command: 'fake',
		run(request, onText) {
			let timer: NodeJS.Timeout | undefined;
			let reject: (e: Error) => void = () => {};
			const done = new Promise<{ text: string; sessionId: string }>((resolve, fail) => {
				reject = fail;
				const lower = request.prompt.toLowerCase();
				const idea = request.instructions.includes('Markdown note');
				const text = idea
					? `# ${request.prompt.split(/\s+/).slice(0, 6).join(' ')}\n\n${request.prompt}\n\n- First step`
					: `You asked: ${request.prompt}`;
				timer = setTimeout(() => {
					if (lower.includes('limit')) fail(new ProviderError('limit', 'Fake usage limit.'));
					else if (lower.includes('fail')) fail(new ProviderError('failed', 'Fake failure.'));
					else {
						const sessionId = request.resume ?? `fake-${++sessions}`;
						onText(text, sessionId);
						resolve({ text, sessionId });
					}
				}, delayMs);
			});
			return {
				done,
				exited: done.then(
					() => {},
					() => {}
				),
				abort() {
					clearTimeout(timer);
					reject(new ProviderError('aborted', 'Cancelled.'));
				}
			};
		}
	};
}
