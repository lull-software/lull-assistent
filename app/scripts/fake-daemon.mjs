import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DEFAULT_CONFIG } from '../../src/core/config.ts';
import { displayName } from '../../src/core/phrases.ts';
import { welcomeRequest } from '../../src/core/prompts.ts';

// A stand-in for the daemon with made-up turns, for the screenshots and the demo. It speaks the
// daemon's JSON lines (docs/protocol.md) and never listens to anything.

const MINUTE = 60_000;

/** A finished turn with made-up content, minutesAgo before now. */
export function sampleTurn(id, minutesAgo, fields, now = Date.now()) {
	const startedAt = now - minutesAgo * MINUTE;
	return {
		id,
		conversationId: id,
		route: 'ask',
		provider: 'claude',
		heard: fields.request,
		reply: '',
		status: 'done',
		error: null,
		startedAt,
		endedAt: startedAt + 4200,
		typed: false,
		note: null,
		...fields
	};
}

const NOTES = '/home/you/Documents/Lull/Ideas';

export const SAMPLE_SERVERS = {
	mail: {
		command: 'uv',
		args: ['run', '--script', '/home/you/mail-mcp/server.py'],
		env: {},
		enabled: true,
		allow: ['search_emails', 'read_email']
	},
	calendar: {
		command: 'npx',
		args: ['calendar-mcp'],
		env: {},
		enabled: true,
		allow: []
	}
};

export const SAMPLE_WELCOME = [
	'The weather today in Antwerp',
	'Unread emails that need an answer',
	'The open tasks in ~/Notes/todo.md'
];

const WELCOME_REPLY =
	'Good morning. Antwerp gets light rain and 9 degrees, so take a coat. Nora asks if the venue on Friday is fine, and she needs to know before noon. Two tasks are open: call the plumber and return the ladder.';

/** Sorted by description, as the daemon sends them. */
export const SAMPLE_SPEAKERS = [
	['alsa_output.pci-0000_00_1f.3.analog-stereo', 'Built-in Audio Analog Stereo'],
	['bluez_output.00_00_00_00_00_00.1', 'Kitchen speaker'],
	['alsa_output.pci-0000_01_00.1.hdmi-stereo', 'Monitor Digital Stereo (HDMI)'],
	['alsa_output.usb-Generic_USB_Headset-00.analog-stereo', 'USB Headset Analog Stereo']
].map(([name, description], i) => ({ name, description, default: i === 0, connected: true }));

/** Made-up T3 Code threads, newest first, as the daemon's `threads` returns them. */
export function sampleThreads(now = Date.now()) {
	const thread = (n, minutesAgo, fields) => ({
		id: `00000000-0000-4000-8000-00000000000${n}`,
		waitingForInput: false,
		settled: false,
		snoozed: false,
		updatedAt: now - minutesAgo * MINUTE,
		link: `https://app.t3.codes/threads/demo/00000000-0000-4000-8000-00000000000${n}`,
		...fields
	});
	return [
		thread(1, 6, {
			title: 'Add a dark mode to the settings page',
			project: 'garden-app',
			status: 'running'
		}),
		thread(2, 25, {
			title: 'Find out why the export times out',
			project: 'garden-app',
			status: 'running',
			waitingForInput: true
		}),
		thread(3, 70, {
			title: 'Write the release notes for 2.4',
			project: 'docs',
			status: 'completed'
		}),
		thread(4, 180, {
			title: 'Fix the flaky sign-in test',
			project: 'garden-app',
			status: 'failed'
		}),
		thread(5, 26 * 60, {
			title: 'Move the build to Node 24',
			project: 'tools',
			status: 'completed',
			settled: true
		}),
		thread(6, 30 * 60, {
			title: 'Sketch the onboarding screens',
			project: 'garden-app',
			status: 'completed',
			settled: true
		}),
		thread(7, 50 * 60, {
			title: 'Clean up the old feature flags',
			project: 'tools',
			status: 'interrupted',
			settled: true
		})
	];
}

/** A few days of made-up requests, oldest first, as the daemon's history returns them. */
export function sampleHistory(now = Date.now()) {
	const t = (id, minutesAgo, fields) => sampleTurn(id, minutesAgo, fields, now);
	return [
		t('flour', 60 * 51, {
			typed: true,
			request: 'Convert 180 grams of flour to cups',
			reply:
				'About 1 and a half cups of plain flour. Spoon it into the cup and level it off, or it packs down and you get too much.'
		}),
		t('book-club', 60 * 31, {
			route: 'idea',
			request:
				'I got an idea. A book club where everyone reads a different book on the same subject.',
			reply:
				'# A book club with one subject and many books\n\nEveryone reads their own book on a shared subject and brings back what it taught them.\n\n- One subject a month\n- Ten minutes each to share\n- A shared list of what was read',
			note: `${NOTES}/2026-12-11 0915 A book club with one subject and many books.md`
		}),
		t('stretch', 60 * 26, {
			provider: 'codex',
			request: 'What is a good stretch for a stiff lower back?',
			status: 'failed',
			error: { code: 'limit', message: 'You have hit your usage limit.' }
		}),
		t('egg', 190, {
			request: 'How long do I boil an egg for a soft yolk?',
			reply:
				'Six and a half minutes in water that is already boiling, then straight into cold water. The white sets and the yolk stays runny.'
		}),
		t('australia', 39, {
			conversationId: 'capitals',
			request: 'What is the capital of Australia?',
			reply:
				'Canberra. It was built as a compromise between Sydney and Melbourne, which both wanted the title.'
		}),
		t('new-zealand', 38, {
			conversationId: 'capitals',
			request: 'And New Zealand?',
			reply: 'Wellington, at the southern tip of the North Island.'
		}),
		t('lamp', 4, {
			route: 'idea',
			request: 'I got an idea. A lamp that dims itself when the room goes quiet.',
			reply:
				'# A lamp that dims when the room goes quiet\n\nA bedside lamp that notices when the talking stops and fades out over a few minutes.\n\n- Listens for silence only and records nothing\n- Fades out over ten minutes\n- A tap on the lamp brings it back',
			note: `${NOTES}/2026-12-12 1712 A lamp that dims when the room goes quiet.md`
		})
	];
}

export function sampleStatus(now = Date.now()) {
	return {
		version: JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url))).version,
		protocol: 1,
		pid: 4242,
		name: 'Sail',
		muted: false,
		speaking: false,
		phase: 'listening',
		route: null,
		provider: 'claude',
		draft: null,
		turn: null,
		question: null,
		problems: [],
		engines: {
			listen: 'moonshine-tiny-en',
			request: null,
			gate: 'llama3.2:1b',
			voice: 'supertonic-3 F1'
		},
		download: null,
		stats: {
			startedAt: now - 3 * 60 * MINUTE,
			audioSeconds: 10_800,
			vadSeconds: 2_380,
			utterances: 312,
			speechSeconds: 1_460,
			gated: 6,
			modelCalls: 21,
			turns: 6,
			cpuSeconds: 23.8,
			cpuPercent: 0.22,
			rssMb: 213
		}
	};
}

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, patch) {
	const out = structuredClone(base);
	for (const [k, v] of Object.entries(patch))
		out[k] = isObject(v) && isObject(out[k]) ? merge(out[k], v) : v;
	return out;
}

/**
 * Serves the fake daemon on socketPath. The returned handle changes what it reports:
 * set() merges into the status, finish() records a turn, failNext() makes the next call of a
 * method fail, setSpeakers() changes the output devices (null: PipeWire cannot list them),
 * close() stops it as if the daemon quit.
 */
export async function startFakeDaemon(
	socketPath,
	{
		history = [],
		status = sampleStatus(),
		threads = sampleThreads(),
		welcome = SAMPLE_WELCOME
	} = {}
) {
	fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
	fs.rmSync(socketPath, { force: true });

	let current = structuredClone(status);
	let turns = structuredClone(history);
	let config = structuredClone({
		...DEFAULT_CONFIG,
		welcome: { enabled: true, items: welcome },
		tools: { servers: SAMPLE_SERVERS, files: ['~/Notes/todo.md'], t3: true, desktop: true }
	});
	let speakers = structuredClone(SAMPLE_SPEAKERS);
	const failures = new Map();
	const subscribers = new Set();
	const sockets = new Set();

	const broadcast = (event) => {
		const line = JSON.stringify(event) + '\n';
		for (const s of subscribers) s.write(line);
	};
	const set = (patch) => {
		current = { ...current, ...structuredClone(patch) };
		broadcast({ event: 'status', data: current });
		return current;
	};
	const finish = (turn) => {
		turns = [...turns.filter((t) => t.id !== turn.id), structuredClone(turn)];
		broadcast({ event: 'turn', data: turn });
	};
	const configInfo = () => ({ path: '~/.config/lull-sail/config.json', config, problems: [] });

	function handle(method, params = {}) {
		const failure = failures.get(method);
		if (failure) {
			failures.delete(method);
			throw failure;
		}
		switch (method) {
			case 'status':
				return current;
			case 'mute':
				return set({ muted: true, speaking: false });
			case 'unmute':
				return set({ muted: false });
			case 'toggle':
				return set({ muted: !current.muted, speaking: false });
			case 'cancel': {
				const turn =
					current.turn?.status === 'thinking'
						? { ...current.turn, status: 'cancelled' }
						: current.turn;
				if (turn !== current.turn) finish({ ...turn, note: null, endedAt: Date.now() });
				return set({ phase: 'listening', route: null, draft: null, turn });
			}
			case 'say':
				if (/set up my welcome/i.test(params.text) && !params.aloud)
					config = merge(config, { welcome: { enabled: true, items: SAMPLE_WELCOME } });
				return { turnId: reply(params.text, params.route ?? 'ask', params.aloud) };
			case 'welcome':
				return { turnId: reply(welcomeRequest(new Date()), 'ask', true) };
			case 'answer':
				return set({ question: null });
			case 'history':
				return turns.slice(-(params.limit ?? 50));
			case 'clearHistory':
				turns = [];
				return null;
			case 'config':
				return configInfo();
			case 'configure': {
				config = merge(config, params.patch ?? {});
				if (config.provider !== current.provider) set({ provider: config.provider });
				if (displayName(config.wakeWords) !== current.name)
					set({ name: displayName(config.wakeWords) });
				const voice = config.speak.enabled ? `supertonic-3 ${config.speak.voice}` : null;
				if (voice !== current.engines.voice) set({ engines: { ...current.engines, voice } });
				return configInfo();
			}
			case 'speakers':
				if (!speakers) throw { code: 'failed', message: 'Sail needs PipeWire (pw-dump).' };
				return speakers;
			case 'threads':
				return threads;
			case 'previewVoice': {
				if (!current.engines.voice || ['capturing', 'thinking'].includes(current.phase))
					return current;
				const shown = set({ phase: 'talking', route: null });
				setTimeout(() => current.phase === 'talking' && set({ phase: 'listening' }), 2500);
				return shown;
			}
			default:
				throw { code: 'unknown_method', message: `Unknown method ${method}.` };
		}
	}

	/** Answers a typed request word by word, the way a provider streams. */
	function reply(text, route, aloud = false) {
		const id = `typed-${Date.now()}`;
		const words = (
			route === 'idea'
				? `# ${text.split(/\s+/).slice(0, 6).join(' ')}\n\nA made-up note from the demo daemon.\n\n- Nothing was sent anywhere`
				: /Welcome me/.test(text)
					? WELCOME_REPLY
					: /set up my welcome/i.test(text)
						? aloud
							? 'What would you like to hear? I can look up the weather, your unread emails and the tasks in a file.'
							: 'Your welcome is set: the weather, your emails and your open tasks.'
						: `You asked: ${text}. This made-up answer comes from the demo daemon, word by word.`
		).split(' ');
		let turn = sampleTurn(id, 0, {
			route,
			request: text,
			typed: !aloud,
			status: 'thinking'
		});
		set({ phase: 'thinking', route, draft: null, turn });
		let i = 0;
		const timer = setInterval(() => {
			if (current.turn?.id !== id || current.turn.status !== 'thinking')
				return clearInterval(timer);
			turn = { ...turn, reply: words.slice(0, ++i).join(' ') };
			if (i < words.length) return set({ turn });
			clearInterval(timer);
			turn = { ...turn, status: 'done', endedAt: Date.now() };
			finish({ ...turn, note: route === 'idea' ? `${NOTES}/demo.md` : null });
			set({ phase: 'followup', turn });
			setTimeout(
				() => current.phase === 'followup' && set({ phase: 'listening', route: null }),
				8000
			);
		}, 90);
		return id;
	}

	const server = net.createServer((socket) => {
		sockets.add(socket);
		socket.setEncoding('utf8');
		let buffer = '';
		socket.on('data', (chunk) => {
			buffer += chunk;
			let nl;
			while ((nl = buffer.indexOf('\n')) !== -1) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				let request;
				try {
					request = JSON.parse(line);
				} catch {
					continue;
				}
				const { id, method, params } = request;
				try {
					if (method === 'subscribe') subscribers.add(socket);
					const result = handle(method === 'subscribe' ? 'status' : method, params ?? undefined);
					socket.write(JSON.stringify({ id, result }) + '\n');
				} catch (error) {
					socket.write(
						JSON.stringify({
							id,
							error: { code: error.code ?? 'failed', message: error.message }
						}) + '\n'
					);
				}
			}
		});
		socket.on('error', () => {});
		socket.on('close', () => {
			sockets.delete(socket);
			subscribers.delete(socket);
		});
	});
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(socketPath, resolve);
	});
	fs.chmodSync(socketPath, 0o600);

	return {
		get status() {
			return current;
		},
		get history() {
			return turns;
		},
		set,
		finish,
		failNext: (method, code, message) => failures.set(method, { code, message }),
		setSpeakers: (list) => (speakers = structuredClone(list)),
		close: () =>
			new Promise((resolve) => {
				for (const s of sockets) s.destroy();
				server.close(() => resolve());
			})
	};
}
