import electron from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import {
	SAMPLE_SPEAKERS,
	sampleHistory,
	sampleStatus,
	sampleTurn,
	startFakeDaemon
} from './fake-daemon.mjs';

// Screenshots of every state of the window, against the fake daemon, with no microphone and no
// window on screen (Chromium's headless platform). Usage: npm run screenshots [-- <folder>]

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(process.argv[2] ?? path.join(appDir, 'out/screenshots'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-sail-shots-'));
const runtime = process.env.XDG_RUNTIME_DIR || scratch;
const socket = path.join(runtime, `lull-sail-shots-${process.pid}`, 'daemon.sock');
const SIZES = { desktop: [1100, 760], phone: [390, 844] };

fs.mkdirSync(outDir, { recursive: true });

const app = await _electron.launch({
	executablePath: electron,
	args: [appDir, '--ozone-platform=headless', '--force-device-scale-factor=2'],
	env: {
		...process.env,
		LULL_SAIL_SOCKET: socket,
		// Electron keeps its own profile here, away from a real copy of the app.
		XDG_CONFIG_HOME: path.join(scratch, 'config')
	}
});
const page = await app.firstWindow();
let fake = null;

async function resize([width, height]) {
	await app.evaluate(
		({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
		[width, height]
	);
	await page.waitForFunction(([w]) => window.innerWidth === w, [width]);
}

/** Both widths of the current state. fullPage also catches what is below the fold. */
async function shot(name, { fullPage = false, scrollY } = {}) {
	// A full page has nothing to scroll, and the scrollbar would leave a strip of the width out.
	const noScrollbar = fullPage
		? await page.addStyleTag({ content: 'html { scrollbar-width: none !important; }' })
		: null;
	for (const [kind, size] of Object.entries(SIZES)) {
		await resize(size);
		// The top bar stays in the window, so a full page is taken from the top.
		if (fullPage || scrollY !== undefined)
			await page.evaluate((y) => window.scrollTo(0, y), scrollY ?? 0);
		await page.waitForTimeout(450);
		await page.screenshot({ path: path.join(outDir, `${name}-${kind}.png`), fullPage });
	}
	if (scrollY !== undefined) await page.evaluate(() => window.scrollTo(0, 0));
	await noScrollbar?.evaluate((el) => el.remove());
	await resize(SIZES.desktop);
	console.log(name);
}

/** Pretends the main process said something about the connection; for states that need a real daemon to fail. */
async function connection(value) {
	await app.evaluate(
		({ BrowserWindow }, v) =>
			BrowserWindow.getAllWindows()[0].webContents.send('lull:connection', v),
		value
	);
}

const text = (t) => page.getByText(t, { exact: false }).first().waitFor();

try {
	await resize(SIZES.desktop);

	// Nothing on the socket yet.
	await text('Start it to listen');
	await shot('not-running');
	await connection({ state: 'starting' });
	await text('Loading the speech models');
	await shot('starting');
	await connection({
		state: 'offline',
		reason: 'It did not start. Run lull-sail doctor in a terminal to see why.',
		canStart: true
	});
	await text('did not start');
	await shot('did-not-start');

	// A first run: no history yet. The app retries the socket every 2 seconds.
	const first = sampleStatus();
	first.stats = {
		...first.stats,
		utterances: 0,
		speechSeconds: 0,
		gated: 0,
		modelCalls: 0,
		turns: 0
	};
	fake = await startFakeDaemon(socket, { status: first, threads: [], welcome: [] });
	await text('No thread changed this week');
	await shot('first-run');
	const tab = (name) => page.getByRole('button', { name, exact: true }).click();

	// Setting up the welcome, by talking and by typing.
	await tab('Talk about it');
	await text('the tasks in a file.');
	await text('Anything else?');
	await shot('welcome-talking', { fullPage: true });
	fake.set({
		phase: 'thinking',
		turn: sampleTurn('setup', 0, {
			request: 'The weather in Antwerp, emails that need an answer, and my todo file',
			status: 'thinking'
		}),
		question: {
			id: 'q0',
			title: 'Read ~/Notes/todo.md',
			detail: 'From now on, when you ask for it and for your welcome.',
			askedAt: Date.now()
		}
	});
	await text('Say yes or no');
	await shot('welcome-asking', { fullPage: true });
	fake.set({ phase: 'listening', question: null, turn: null });
	await page.reload();
	await page
		.getByLabel('What Sail tells you')
		.fill('The weather in Antwerp, emails that need an answer, and my todo file');
	await tab('Set it up');
	await text('When your computer starts, Sail tells you');
	await shot('welcome-set', { fullPage: true });
	await tab('Say it now');
	await text('return the ladder');
	await tab('Done');
	await shot('welcome-said', { fullPage: true });
	await fake.close();
	fake = await startFakeDaemon(socket, {
		status: { ...first, muted: true },
		threads: [],
		welcome: []
	});
	await text('Unmute the microphone to talk about it');
	await shot('welcome-muted', { fullPage: true });
	fake.set({ muted: false, provider: 'codex' });
	await page.getByRole('button', { name: 'Talk about it' }).waitFor({ state: 'detached' });
	await shot('welcome-codex', { fullPage: true });
	await tab('Not now');
	await page.getByLabel('What Sail tells you').waitFor({ state: 'detached' });

	await tab('Chat');
	await text('Nothing yet today');
	await shot('first-run-chat');
	await tab('History');
	await text('Nothing yet');
	await shot('first-run-history');
	await tab('Home');

	// A few days in. A new connection loads the history.
	await fake.close();
	const history = sampleHistory();
	const lamp = history.at(-1);
	fake = await startFakeDaemon(socket, { history, status: { ...sampleStatus(), turn: lamp } });
	await text('Saved to your ideas');
	await text('Waiting for you');
	await shot('listening', { fullPage: true });

	// The list says why it is empty, and reads the threads again when the window comes back.
	fake.failNext('threads', 'failed', 'The t3 command is not installed.');
	await page.reload();
	await text('The t3 command is not installed');
	await shot('threads-failed');
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await text('Waiting for you');

	fake.set({
		phase: 'capturing',
		route: 'ask',
		speaking: true,
		draft: { route: 'ask', text: 'how far away is the moon' }
	});
	await text('Go on');
	await shot('capturing');

	const moon = sampleTurn('moon', 0, {
		request: 'How far away is the moon?',
		heard: 'hey sail how far away is the moon',
		status: 'thinking',
		reply: 'On average about 384,400 kilometres. Light covers that in'
	});
	fake.set({ phase: 'thinking', speaking: false, draft: null, turn: moon });
	await text('Asking Claude');
	await shot('thinking');

	const invite = sampleTurn('invite', 0, {
		request: 'Put the dentist on Friday at ten in my calendar',
		heard: 'hey sail put the dentist on friday at ten in my calendar',
		status: 'thinking',
		reply: ''
	});
	fake.set({
		turn: invite,
		question: {
			id: 'q1',
			title: 'Use create_event from calendar',
			detail: 'title: Dentist\nstart: Friday 10:00\nlength: 30 minutes',
			askedAt: Date.now()
		}
	});
	await text('Say yes or no');
	await shot('asking');

	const task = sampleTurn('task', 0, {
		request: 'Have an agent add a dark mode to the app',
		heard: 'hey sail have an agent add a dark mode to the app',
		status: 'thinking',
		reply: ''
	});
	fake.set({
		turn: task,
		question: {
			id: 'q2',
			title: 'Start a T3 Code thread in app',
			detail:
				'Add a dark mode to the app. Follow the system setting by default, add a switch in Settings, and keep the current colours as the light theme.',
			askedAt: Date.now()
		}
	});
	await text('Start a T3 Code thread in app');
	await shot('asking-t3');
	fake.set({ question: null, turn: moon });

	// A draft to send sits in its own box with a Copy button. A test never writes to a clipboard.
	const email = sampleTurn('email', 0, {
		request: 'Write a short email to Sam that I will be ten minutes late for the standup',
		heard: 'hey sail write a short email to sam that i will be ten minutes late for the standup',
		reply:
			"Here's a short email for Sam.\n\n```\nHi Sam,\n\nI'll be about ten minutes late for the standup. Start without me, and I'll catch up on the notes.\n\nThanks,\nAlex\n```"
	});
	fake.set({ phase: 'followup', turn: email });
	await text('Hi Sam,');
	await shot('draft');
	await page.evaluate(() => (navigator.clipboard.writeText = async () => {}));
	await page.getByRole('button', { name: 'Copy', exact: true }).click();
	await text('Copied');
	fake.set({ phase: 'thinking', turn: moon });

	fake.set({
		phase: 'talking',
		turn: { ...moon, reply: 'On average about 384,400 kilometres. Light covers that in a' }
	});
	await text('Reading the answer');
	await shot('talking-streaming');

	const answered = {
		...moon,
		status: 'done',
		endedAt: Date.now(),
		reply:
			'On average about 384,400 kilometres. Light covers that in a little over a second, and the Apollo crews took about three days.'
	};
	fake.finish({ ...answered, note: null });
	fake.set({ phase: 'talking', turn: answered });
	await text('Reading the answer');
	await shot('talking');
	fake.set({ phase: 'followup' });
	await text('Anything else?');
	await shot('follow-up');

	// Typed at the moment a spoken request went out: the daemon refuses it.
	await tab('Chat');
	await page.getByLabel('Question').waitFor();
	await shot('chat', { fullPage: true });
	fake.failNext('say', 'busy', 'Sail is still answering. Cancel it first.');
	await page.getByLabel('Question').fill('What is the time in Tokyo?');
	await page.getByRole('button', { name: 'Ask', exact: true }).last().click();
	await text('still answering');
	await shot('busy');
	await page.reload();

	fake.set({ phase: 'listening', route: null, muted: true });
	await text('The microphone is closed');
	await shot('muted');

	const failed = sampleTurn('japanese', 0, {
		request: 'Translate good morning into Japanese',
		status: 'failed',
		error: { code: 'limit', message: 'usage limit reached' }
	});
	fake.finish(failed);
	fake.set({
		muted: false,
		turn: failed,
		problems: [
			{ code: 'mic', message: 'pw-record stopped (1): no microphone found' },
			{
				code: 'gate',
				message: 'The local model at http://127.0.0.1:11434 did not answer (fetch failed).'
			}
		]
	});
	await text('Needs attention');
	await shot('needs-attention');

	fake.set({ problems: [], turn: answered });
	await tab('History');
	await shot('history', { fullPage: true });
	await shot('history-scrolled', { scrollY: 400 });
	await page.getByRole('button', { name: /book club/ }).click();
	await text('Show less');
	await shot('history-open', { fullPage: true });

	await page.getByRole('button', { name: 'Settings' }).click();
	await text('Answers come from');
	await shot('settings', { fullPage: true });
	await page.getByRole('button', { name: 'Clear history' }).click();
	await text('This cannot be undone');
	await shot('settings-clear', { fullPage: true });

	await page.getByRole('button', { name: 'Keep it' }).click();

	const name = page.getByLabel('Name to call it');
	await name.fill('mister AI, Sail');
	await name.blur();
	await text('needs no "Hey mister AI"');
	await shot('settings-name', { fullPage: true });
	await page.getByRole('radio', { name: /English and Dutch/ }).click();
	fake.set({ download: { model: 'parakeet-v3', done: 196e6, total: 487e6 } });
	await text('Downloading the speech model for Dutch');
	await shot('settings-downloading', { fullPage: true });
	fake.set({ download: { model: 'parakeet-v3', done: 487e6, total: 487e6 } });
	await text('Unpacking the speech model for Dutch');
	await shot('settings-unpacking', { fullPage: true });
	const downloadProblem = {
		code: 'download',
		message:
			'The parakeet-v3 speech model did not download (fetch failed). Sail listens with moonshine-tiny-en and tries again when it restarts.'
	};
	fake.set({ download: null, problems: [downloadProblem] });
	await text('could not set up the speech model for Dutch');
	await shot('settings-download-failed', { fullPage: true });
	fake.set({ problems: [], engines: { ...sampleStatus().engines, listen: 'parakeet-v3' } });
	await text('Sail answers in the language you speak');
	await shot('settings-dutch', { fullPage: true });

	await page.getByRole('radio', { name: 'Warm' }).click();
	await text('supertonic-3 M5');
	await shot('settings-voice', { fullPage: true });
	await page.getByRole('radio', { name: 'Faster' }).click();
	await page.getByRole('radio', { name: 'Faster', checked: true }).waitFor();
	await shot('settings-speed', { fullPage: true });
	fake.set({
		engines: { ...fake.status.engines, voice: null },
		download: { model: 'supertonic-3', done: 52e6, total: 128_774_318 }
	});
	await text('Downloading the voice');
	await shot('settings-voice-downloading', { fullPage: true });
	fake.set({
		download: null,
		problems: [
			{
				code: 'voice',
				message:
					'The supertonic-3 voice did not download (fetch failed). Sail shows answers without reading them and tries again when it restarts.'
			}
		]
	});
	await text('without reading them');
	await shot('settings-voice-failed', { fullPage: true });
	fake.set({ problems: [], engines: { ...fake.status.engines, voice: 'supertonic-3 M5' } });

	const systemDefault = page.getByRole('checkbox', { name: /System default/ });
	await page.getByRole('checkbox', { name: /Kitchen speaker/ }).check();
	await page.getByRole('checkbox', { name: /System default/, checked: false }).waitFor();
	await page.getByRole('checkbox', { name: /USB Headset/ }).check();
	await shot('settings-speakers', { fullPage: true });
	const test = page.getByRole('button', { name: 'Test the voice' });
	await test.click();
	await page.getByRole('button', { name: 'Stop' }).waitFor();
	await test.waitFor();
	// The fake's sample would end before both sizes are shot, so this talk lasts until Stop.
	fake.set({ phase: 'talking', route: null });
	await shot('settings-speakers-testing', { fullPage: true });
	await page.getByRole('button', { name: 'Stop' }).click();
	await test.waitFor();
	fake.setSpeakers(
		SAMPLE_SPEAKERS.map((s) =>
			s.description === 'Kitchen speaker' ? { ...s, connected: false } : s
		)
	);
	await text('Not connected');
	await shot('settings-speakers-missing', { fullPage: true });
	fake.setSpeakers(null);
	await text('could not list the speakers');
	await shot('settings-speakers-failed', { fullPage: true });
	fake.setSpeakers(SAMPLE_SPEAKERS);
	await systemDefault.check();
	await text('Follows your sound settings, now Built-in Audio');

	await page.getByRole('button', { name: 'Settings', pressed: true }).click();
	// The lit gear goes back to the tab Settings was opened from.
	await page.getByRole('heading', { name: 'History' }).waitFor();
	await tab('Home');
	await text('Say "Hey mister AI"');
	await shot('listening-name');
	fake.set({ phase: 'talking', route: null });
	await text('Trying the voice');
	await shot('trying-voice');
	fake.set({ phase: 'listening' });
	fake.set({ problems: [downloadProblem] });
	await text('Needs attention');
	await shot('download-failed');
} finally {
	await app.close();
	await fake?.close();
	fs.rmSync(scratch, { recursive: true, force: true });
	fs.rmSync(path.dirname(socket), { recursive: true, force: true });
}
console.log(`Saved in ${outDir}`);
