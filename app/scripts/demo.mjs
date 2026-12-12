import { spawn } from 'node:child_process';
import electron from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleHistory, sampleStatus, sampleTurn, startFakeDaemon } from './fake-daemon.mjs';

// The app against the fake daemon, acting out a few requests in a loop: no microphone, no
// provider, nothing leaves the machine. Run `npm run build` first. Usage: npm run demo
// Arguments after `--` go to Electron.

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runtime = process.env.XDG_RUNTIME_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'lull-demo-'));
const socket = path.join(runtime, 'lull-assistent-demo', 'daemon.sock');

const history = sampleHistory();
const fake = await startFakeDaemon(socket, {
	history,
	status: { ...sampleStatus(), turn: history.at(-1) }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SCRIPT = [
	{
		heard: 'hey lull how far away is the moon',
		request: 'How far away is the moon?',
		reply:
			'On average about 384,400 kilometres. Light covers that in a little over a second, and the Apollo crews took about three days.'
	},
	{
		route: 'idea',
		heard: 'i got an idea a shelf that tells you which spice is running low',
		request: 'I got an idea. A shelf that tells you which spice is running low.',
		reply:
			'# A spice shelf that knows what runs low\n\nA shelf with a small scale under each jar that notices when one gets light.\n\n- A soft light under the jar\n- A shopping list on the phone'
	}
];

async function act({ route = 'ask', heard, request, reply }) {
	if (stopped) return;
	fake.set({ speaking: true });
	await sleep(1200);
	const words = heard.split(' ');
	for (let i = 2; i <= words.length && !stopped; i++) {
		fake.set({ phase: 'capturing', route, draft: { route, text: words.slice(2, i).join(' ') } });
		await sleep(220);
	}
	const id = `demo-${Date.now()}`;
	let turn = sampleTurn(id, 0, { route, heard, request, status: 'thinking' });
	fake.set({ phase: 'thinking', speaking: false, draft: null, turn });
	await sleep(900);
	const parts = reply.split(' ');
	for (let i = 1; i <= parts.length && !stopped; i++) {
		turn = { ...turn, reply: parts.slice(0, i).join(' ') };
		fake.set({ turn });
		await sleep(70);
	}
	turn = { ...turn, status: 'done', endedAt: Date.now() };
	fake.finish({
		...turn,
		note: route === 'idea' ? '/home/you/Documents/Lull/Ideas/demo.md' : null
	});
	fake.set({ phase: 'followup', turn });
	await sleep(6000);
	fake.set({ phase: 'listening', route: null });
	await sleep(5000);
}

let stopped = false;
const child = spawn(electron, [appDir, ...process.argv.slice(2)], {
	stdio: 'inherit',
	env: { ...process.env, LULL_ASSISTENT_SOCKET: socket }
});
const stop = async () => {
	stopped = true;
	child.kill();
	await fake.close();
	fs.rmSync(path.dirname(socket), { recursive: true, force: true });
	process.exit(0);
};
child.on('exit', stop);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await sleep(4000);
while (!stopped) for (const step of SCRIPT) await act(step);
