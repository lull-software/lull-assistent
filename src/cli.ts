import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { connect, DaemonError, type Client } from './client.ts';
import { VOICE_MODEL, type Config } from './core/config.ts';
import type { ServerEvent, Status } from './core/protocol.ts';
import type { Tool } from './engine/mcp.ts';
import { enabledServers } from './core/tools.ts';
import type { RouteId, TurnRecord } from './core/types.ts';
import { readConfig } from './engine/config-file.ts';
import { installModel, isInstalled, MODELS, type ModelId } from './engine/models.ts';
import { paths } from './engine/paths.ts';
import { onPath } from './engine/proc.ts';
import { listSpeakers } from './engine/speakers.ts';
import { speechModelId } from './engine/speech.ts';
import { findPlayer } from './engine/voice.ts';

const HELP = `lull-sail: a voice assistant that listens locally and asks Claude, Codex or Gemini only when you mean it.

Usage:
  lull-sail daemon            Start listening (keeps running)
  lull-sail status [--json]   What it is doing now
  lull-sail watch             Follow what it does, live
  lull-sail mute | unmute | toggle | cancel
  lull-sail allow | deny      Answer the question Sail asks before a tool changes something
  lull-sail say [--idea] <text>
                              Ask something by typing; --idea saves it as a note
  lull-sail welcome           Say now what Sail says when the computer starts
  lull-sail history [-n 20] [--json]
  lull-sail speakers [<number>... | default]
                              The output devices; pick the ones Sail talks on, all at once
  lull-sail setup             Download the speech models and the local model
  lull-sail doctor            Check that everything it needs is in place
  lull-sail service install   Start it with your session (systemd user service)
  lull-sail service uninstall
  lull-sail mcp               Sail's own MCP server, which Claude starts (not for you)

daemon options:
  --audio-file <f.wav>  Listen to a 16 kHz mono WAV file instead of the microphone
  --realtime            Play the file at real speed (default: as fast as possible)
  --fake-provider       Answer without calling any provider
  --speak-to <f.wav>    Write what Sail says to a WAV file instead of the speakers
  --exit-when-done      Exit once the file is done and every request settled
  --no-socket           Do not open the control socket

Config: ${paths.config}
`;

const argv = process.argv.slice(2);
const command = argv[0] ?? 'help';
const rest = argv.slice(1);

const out = (line = '') => process.stdout.write(`${line}\n`);
const fail = (message: string): never => {
	process.stderr.write(`${message}\n`);
	process.exit(1);
};

async function withClient<T>(fn: (c: Client) => Promise<T>): Promise<T> {
	let client: Client;
	try {
		client = await connect();
	} catch (e) {
		return fail((e as Error).message);
	}
	try {
		return await fn(client);
	} catch (e) {
		return fail(e instanceof DaemonError ? e.message : String(e));
	} finally {
		client.close();
	}
}

function describe(s: Status): string {
	if (s.question) return `Asks: ${s.question.title}. Answer with: lull-sail allow | deny`;
	if (s.muted) return 'Muted';
	switch (s.phase) {
		case 'listening':
			return s.speaking ? 'Listening, someone is talking' : 'Listening';
		case 'capturing':
			return `Taking down ${s.route === 'idea' ? 'an idea' : 'a request'}: "${s.draft?.text ?? ''}"`;
		case 'thinking':
			return `Asking ${s.provider}`;
		case 'followup':
			return 'Listening for a follow-up';
		case 'talking':
			return 'Reading the answer aloud';
	}
}

function turnLine(t: TurnRecord): string {
	const time = new Date(t.endedAt ?? t.startedAt).toLocaleTimeString();
	const said = t.request ?? t.heard;
	const head = `${time}  ${t.route === 'idea' ? 'idea' : 'ask '}  ${said}`;
	if (t.status === 'done') {
		return `${head}\n    ${t.reply.replace(/\n+/g, '\n    ')}${t.note ? `\n    saved to ${t.note}` : ''}`;
	}
	if (t.status === 'failed') return `${head}\n    failed: ${t.error?.message ?? 'unknown error'}`;
	return `${head}\n    ${t.status}`;
}

async function daemonCommand() {
	const { values } = parseArgs({
		args: rest,
		options: {
			'audio-file': { type: 'string' },
			realtime: { type: 'boolean', default: false },
			'fake-provider': { type: 'boolean', default: false },
			'speak-to': { type: 'string' },
			'exit-when-done': { type: 'boolean', default: false },
			'no-socket': { type: 'boolean', default: false }
		}
	});
	const { startDaemon } = await import('./engine/daemon.ts');
	const { serve } = await import('./engine/server.ts');
	const { fakeProvider } = await import('./engine/providers/fake.ts');
	const log = (line: string) => process.stderr.write(`${line}\n`);
	const file = values['audio-file'];
	let daemon;
	try {
		daemon = await startDaemon({
			input: file ? { kind: 'file', file, realtime: values.realtime! } : { kind: 'mic' },
			provider: values['fake-provider'] ? fakeProvider() : undefined,
			speakTo: values['speak-to'],
			log
		});
	} catch (e) {
		return fail((e as Error).message);
	}
	let server: { close(): void } | null = null;
	if (!values['no-socket']) {
		try {
			server = await serve(daemon, paths.socket, log);
		} catch (e) {
			await daemon.stop();
			return fail((e as Error).message);
		}
	}
	const s = daemon.status();
	log(`Lull Sail ${s.version} is ${s.muted ? 'muted' : 'listening'}.`);
	log(
		`  speech: ${s.engines.listen}${s.engines.request ? `, requests: ${s.engines.request}` : ''}`
	);
	log(`  gate: ${s.engines.gate ?? 'wake word and idea phrases only'}, provider: ${s.provider}`);
	log(`  voice: ${s.engines.voice ?? 'answers are not read aloud'}`);
	for (const p of s.problems) log(`  problem: ${p.message}`);
	if (process.env.LULL_SAIL_TRACE) {
		daemon.subscribe((e) => {
			if (e.event === 'turn') log(`turn ${JSON.stringify(e.data)}`);
			else
				log(
					`status ${e.data.phase}${e.data.muted ? ' muted' : ''}${e.data.speaking ? ' speaking' : ''}`
				);
		});
	}

	let stopping = false;
	const stop = async (code: number) => {
		if (stopping) return;
		stopping = true;
		server?.close();
		await daemon.stop();
		process.exit(code);
	};
	process.on('SIGINT', () => void stop(0));
	process.on('SIGTERM', () => void stop(0));

	if (file) {
		try {
			await daemon.finished;
		} catch (e) {
			log(`audio file: ${(e as Error).message}`);
			return stop(1);
		}
		const end = daemon.status();
		const turns = daemon.history(end.stats.turns || 1).slice(-end.stats.turns);
		log(
			JSON.stringify({
				audioSeconds: end.stats.audioSeconds,
				vadSeconds: end.stats.vadSeconds,
				utterances: end.stats.utterances,
				gated: end.stats.gated,
				modelCalls: end.stats.modelCalls,
				turns: end.stats.turns,
				cpuSeconds: end.stats.cpuSeconds
			})
		);
		if (end.stats.turns) for (const t of turns) out(JSON.stringify(t));
		if (values['exit-when-done']) return stop(0);
	}
}

async function statusCommand() {
	const { values } = parseArgs({
		args: rest,
		options: { json: { type: 'boolean', default: false } }
	});
	await withClient(async (c) => {
		const s = await c.call('status');
		if (values.json) return out(JSON.stringify(s, null, 2));
		out(describe(s));
		out(`Provider: ${s.provider}`);
		out(
			`Speech: ${s.engines.listen}${s.engines.request ? `, requests: ${s.engines.request}` : ''}`
		);
		out(`Gate: ${s.engines.gate ?? 'wake word and idea phrases only'}`);
		const up = (Date.now() - s.stats.startedAt) / 1000;
		out(
			`Heard ${s.stats.utterances} utterances in ${Math.round(s.stats.audioSeconds)} s of audio; ` +
				`${s.stats.gated} were for Sail, ${s.stats.turns} requests sent.`
		);
		out(
			`CPU ${s.stats.cpuPercent}% of one core lately (${s.stats.cpuSeconds.toFixed(1)} s in ${Math.round(up)} s), memory ${s.stats.rssMb} MB.`
		);
		for (const p of s.problems) out(`Problem: ${p.message}`);
	});
}

async function watchCommand() {
	const { values } = parseArgs({
		args: rest,
		options: { json: { type: 'boolean', default: false } }
	});
	const client = await connect().catch((e: Error) => fail(e.message));
	let last = '';
	const show = (e: ServerEvent) => {
		if (values.json) return out(JSON.stringify(e));
		if (e.event === 'turn') return out(turnLine(e.data));
		const line = describe(e.data);
		if (line !== last) out(`${new Date().toLocaleTimeString()}  ${line}`);
		last = line;
	};
	client.onEvent(show);
	client.onClose(() => process.exit(0));
	show({ event: 'status', data: await client.call('subscribe') });
}

async function sayCommand() {
	const { values, positionals } = parseArgs({
		args: rest,
		allowPositionals: true,
		options: { idea: { type: 'boolean', default: false } }
	});
	const text = positionals.join(' ').trim();
	if (!text) fail('Usage: lull-sail say [--idea] <text>');
	const route: RouteId = values.idea ? 'idea' : 'ask';
	await showAnswer((c) => c.call('say', { text, route }));
}

async function showAnswer(start: (c: Client) => Promise<{ turnId: string }>) {
	const client = await connect().catch((e: Error) => fail(e.message));
	let turnId: string | null = null;
	client.onEvent((e) => {
		if (e.event !== 'turn' || e.data.id !== turnId) return;
		out(e.data.status === 'done' ? e.data.reply : turnLine(e.data));
		if (e.data.note) out(`\nSaved to ${e.data.note}`);
		client.close();
		process.exitCode = e.data.status === 'done' ? 0 : 1;
	});
	await client.call('subscribe');
	try {
		({ turnId } = await start(client));
	} catch (e) {
		fail((e as Error).message);
	}
}

async function historyCommand() {
	const { values } = parseArgs({
		args: rest,
		options: {
			n: { type: 'string', short: 'n', default: '20' },
			json: { type: 'boolean', default: false }
		}
	});
	await withClient(async (c) => {
		const turns = await c.call('history', { limit: Number(values.n) || 20 });
		if (values.json) return out(JSON.stringify(turns, null, 2));
		if (!turns.length) return out('Nothing asked yet.');
		for (const t of turns) out(turnLine(t) + '\n');
	});
}

function wantedModels(config: Config): ModelId[] {
	const ids: ModelId[] = ['silero-vad', speechModelId(config.listen)];
	if (config.request) ids.push(speechModelId(config.request));
	if (config.speak.enabled) ids.push(VOICE_MODEL);
	return [...new Set(ids)];
}

async function ollamaHas(config: Config): Promise<boolean | null> {
	try {
		const res = await fetch(`${config.gate.url.replace(/\/+$/, '')}/api/tags`, {
			signal: AbortSignal.timeout(3000)
		});
		const body = (await res.json()) as { models?: { name: string }[] };
		const want = config.gate.model!.includes(':')
			? config.gate.model!
			: `${config.gate.model}:latest`;
		return (body.models ?? []).some((m) => m.name === want);
	} catch {
		return null;
	}
}

async function speakersCommand() {
	await withClient(async (c) => {
		let list = await c.call('speakers');
		if (rest.length) {
			const reset = rest.join() === 'default';
			const picked = rest.map((arg) => list[Number(arg) - 1]?.name);
			if (!reset && !picked.every(Boolean))
				fail(`Pick numbers from 1 to ${list.length}, or default.`);
			await c.call('configure', { patch: { speakers: reset ? [] : picked } });
			list = await c.call('speakers');
		}
		const chosen = (await c.call('config')).config.speakers;
		list.forEach((s, i) => {
			const on = chosen.length ? chosen.includes(s.name) : s.default;
			const notes = [s.default && 'default', !s.connected && 'not connected'].filter(Boolean);
			out(
				`${on ? '*' : ' '} ${i + 1}  ${s.description}${notes.length ? ` (${notes.join(', ')})` : ''}`
			);
		});
		out();
		out(
			chosen.length
				? 'Sail talks on the ones marked *, all at once, or on the default output when none of them is connected.'
				: "Sail talks on the system's default output."
		);
		out('Pick with: lull-sail speakers 1 3, or: lull-sail speakers default');
	});
}

async function setupCommand() {
	const { config } = readConfig();
	for (const id of wantedModels(config)) {
		if (isInstalled(id)) {
			out(`ok    ${MODELS[id].label}`);
			continue;
		}
		out(`get   ${MODELS[id].label}`);
		let shown = -1;
		try {
			await installModel(id, (done, total) => {
				const pct = total ? Math.floor((100 * done) / total) : 0;
				if (pct !== shown && pct % 10 === 0) {
					shown = pct;
					process.stdout.write(`      ${pct}%\r`);
				}
			});
			out(`ok    ${MODELS[id].label}, checksum verified`);
		} catch (e) {
			fail(`Could not install ${MODELS[id].label}: ${(e as Error).message}`);
		}
	}
	if (config.gate.model && config.gate.api === 'ollama') {
		const has = await ollamaHas(config);
		if (has === null) {
			out(
				`skip  Ollama is not running at ${config.gate.url}. Without it only "hey Sail" and idea phrases trigger.`
			);
		} else if (has) {
			out(`ok    Local model ${config.gate.model}`);
		} else if (onPath('ollama')) {
			out(`get   Local model ${config.gate.model} (ollama pull)`);
			const r = spawnSync('ollama', ['pull', config.gate.model], { stdio: 'inherit' });
			if (r.status !== 0) fail(`ollama pull ${config.gate.model} failed.`);
		} else {
			out(`fix   Pull the local model: ollama pull ${config.gate.model}`);
		}
	}
	out('\nDone. Check the rest with: lull-sail doctor');
}

function run(command: string, args: string[]): { ok: boolean; text: string } {
	const r = spawnSync(command, args, { encoding: 'utf8', timeout: 15_000 });
	return { ok: r.status === 0, text: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

async function doctorCommand() {
	const { config, problems } = readConfig();
	let bad = 0;
	const ok = (line: string) => out(`ok    ${line}`);
	const fix = (line: string) => {
		bad++;
		out(`fix   ${line}`);
	};
	for (const p of problems) fix(`Config: ${p}`);
	for (const id of wantedModels(config)) {
		if (isInstalled(id)) ok(MODELS[id].label);
		else fix(`${MODELS[id].label} is not installed. Run: lull-sail setup`);
	}
	const recorder = ['pw-record', 'parec', 'arecord'].find((c) => onPath(c));
	if (recorder) ok(`Microphone recorder: ${recorder}`);
	else fix('No recorder found. Install pipewire (pw-record).');
	if (config.request?.engine === 'whisper.cpp') {
		if (onPath(config.request.server)) ok(`whisper.cpp server: ${onPath(config.request.server)}`);
		else
			fix(
				`whisper-server not found (${config.request.server}). Install whisper.cpp or set request.server.`
			);
	}
	if (!config.gate.model) ok('Local model off: only "hey Sail" and idea phrases trigger');
	else if (config.gate.api === 'ollama') {
		const has = await ollamaHas(config);
		if (has) ok(`Local model ${config.gate.model} in Ollama`);
		else if (has === false)
			fix(`Ollama does not have ${config.gate.model}. Run: ollama pull ${config.gate.model}`);
		else
			fix(
				`Ollama is not answering at ${config.gate.url}. Without it fewer requests are recognised.`
			);
	} else ok(`Local model ${config.gate.model} at ${config.gate.url} (not checked)`);

	const cli = config.providers[config.provider].command;
	const where = onPath(cli);
	if (!where)
		fix(
			`${config.provider}: "${cli}" is not on PATH. Install it or set providers.${config.provider}.command.`
		);
	else if (config.provider === 'claude') {
		const r = run(where, ['auth', 'status', '--json']);
		const signedIn = r.ok && /"loggedIn"\s*:\s*true/.test(r.text);
		if (signedIn) ok(`Claude is signed in (${where})`);
		else fix('Claude is not signed in. Run: claude, then /login');
	} else if (config.provider === 'codex') {
		const r = run(where, ['login', 'status']);
		if (r.ok) ok(`Codex is signed in (${where})`);
		else fix('Codex is not signed in. Run: codex login');
	} else ok(`Antigravity found (${where}); sign-in is checked on the first request`);
	for (const other of ['claude', 'codex', 'antigravity'] as const) {
		if (other === config.provider) continue;
		const c = config.providers[other].command;
		out(`      ${other}: ${onPath(c) ? 'installed' : 'not installed'}`);
	}
	for (const [name, server] of enabledServers(config.tools.servers)) {
		const found = onPath(server.command);
		if (found) ok(`MCP server ${name} (${found})`);
		else fix(`MCP server ${name}: "${server.command}" is not on PATH. Fix tools.servers.${name}.`);
	}
	if (config.tools.t3) {
		const { readProjects } = await import('./engine/t3.ts');
		const t3 = onPath('t3');
		if (!t3) fix('tools.t3 is on, but t3 is not on PATH. Install T3 Code or turn it off.');
		else
			await readProjects().then(
				(list) => ok(`T3 Code (${t3}), ${list.length} projects`),
				(e: Error) => fix(`Could not read the T3 Code projects: ${e.message}`)
			);
	}
	if (config.tools.desktop) {
		const missing = ['wpctl', 'busctl'].filter((c) => !onPath(c));
		const { listApps } = await import('./engine/desktop.ts');
		if (missing.length)
			fix(
				`tools.desktop is on, but ${missing.join(' and ')} is not on PATH. Install pipewire and systemd.`
			);
		else
			ok(
				`Apps and sound: ${listApps().length} apps, started with ${onPath('uwsm') ? 'uwsm' : 'systemd-run and gio'}`
			);
	}
	if (config.speak.enabled) {
		const player = findPlayer()?.(44_100, null)[0];
		if (player) ok(`Answers are read aloud (${player})`);
		else fix('No audio player found, so answers are not read aloud. Install pipewire (pw-play).');
	}
	if (config.speakers.length) {
		const connected = await listSpeakers().catch(() => null);
		if (!connected)
			fix('Sail cannot list the speakers (pw-dump), so it plays on the default output.');
		else
			for (const name of config.speakers) {
				const found = connected.find((s) => s.name === name);
				if (found) ok(`Speaker: ${found.description}`);
				else out(`      Not connected, skipped until it is: ${name}`);
			}
	}
	if (onPath('notify-send')) ok('Notifications (notify-send)');
	else out('      notify-send missing: answers only show in the app and the bar');
	try {
		const c = await connect();
		const s = await c.call('status');
		c.close();
		ok(`Daemon running, ${describe(s).toLowerCase()}`);
		for (const p of s.problems) fix(p.message);
	} catch {
		out('      Daemon not running. Start it with: lull-sail daemon');
	}
	out(bad ? `\n${bad} thing${bad === 1 ? '' : 's'} to fix.` : '\nAll good.');
	process.exitCode = bad ? 1 : 0;
}

/** systemd reads % as a specifier and splits on spaces unless quoted. */
function unitWord(value: string): string {
	const v = value.replace(/%/g, '%%');
	return /[\s"\\]/.test(v) ? `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : v;
}

export function serviceUnit(node: string, script: string, pathEnv: string): string {
	return [
		'[Unit]',
		'Description=Lull Sail, a local voice assistant',
		'After=pipewire.service pipewire-pulse.service',
		'Wants=pipewire.service',
		'',
		'[Service]',
		`ExecStart=${unitWord(node)} ${unitWord(script)} daemon`,
		// The PATH of the shell that installed it, so the provider CLIs are found as they are there.
		`Environment=${unitWord(`PATH=${pathEnv}`)}`,
		'Restart=on-failure',
		'RestartSec=5',
		'',
		'[Install]',
		'WantedBy=default.target',
		''
	].join('\n');
}

function serviceCommand() {
	const action = rest[0];
	const dir = path.join(
		process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
		'systemd/user'
	);
	const unit = path.join(dir, 'lull-sail.service');
	const script = fileURLToPath(new URL('./cli.ts', import.meta.url));
	const text = serviceUnit(process.execPath, script, process.env.PATH ?? '/usr/bin:/bin');
	const systemctl = (...args: string[]) =>
		spawnSync('systemctl', ['--user', ...args], { stdio: 'inherit' }).status === 0;
	if (action === 'print') return out(text);
	if (action === 'install') {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(unit, text);
		if (!systemctl('daemon-reload') || !systemctl('enable', '--now', 'lull-sail.service')) {
			fail(`Wrote ${unit}, but systemctl failed.`);
		}
		out(`Lull Sail now starts with your session (${unit}).`);
		out('Run this again after you move the repository or upgrade Node.');
		return;
	}
	if (action === 'uninstall') {
		systemctl('disable', '--now', 'lull-sail.service');
		fs.rmSync(unit, { force: true });
		systemctl('daemon-reload');
		return out('Removed the service.');
	}
	fail('Usage: lull-sail service install | uninstall | print');
}

async function simple(method: 'mute' | 'unmute' | 'toggle' | 'cancel') {
	await withClient(async (c) => out(describe(await c.call(method))));
}

async function answerCommand(allow: boolean) {
	await withClient(async (c) => {
		const s = await c.call('status');
		if (!s.question) return fail('Sail is not asking anything.');
		await c.call('answer', { allow });
		out(`${allow ? 'Allowed' : 'Denied'}: ${s.question.title}`);
	});
}

async function mcpCommand() {
	const { serveMcp, approveTool, askDaemon } = await import('./engine/mcp.ts');
	const { VERSION } = await import('./engine/daemon.ts');
	const { describeTool } = await import('./core/tools.ts');
	type Describe = (
		name: string,
		input: Record<string, unknown>
	) => Promise<{ title: string; detail: string } | null> | { title: string; detail: string } | null;
	const { describeWelcome, welcomeTool } = await import('./engine/welcome.ts');
	const { fileTools } = await import('./engine/files.ts');
	const files = fileTools();
	const tools: Tool[] = [welcomeTool(), ...files.tools];
	const describers: Describe[] = [describeWelcome, files.describe];
	if (process.env.LULL_T3 === '1') {
		const { describeT3, t3Tools } = await import('./engine/t3.ts');
		tools.push(...t3Tools());
		describers.push(describeT3);
	}
	if (process.env.LULL_DESKTOP === '1') {
		const { describeDesktop, desktopTools } = await import('./engine/desktop.ts');
		tools.push(...desktopTools());
		describers.push(describeDesktop);
	}
	const describe = async (name: string, input: Record<string, unknown>) => {
		for (const d of describers) {
			const question = await d(name, input);
			if (question) return question;
		}
		return describeTool(name, input);
	};
	await serveMcp([approveTool(askDaemon, describe), ...tools], VERSION);
}

switch (command) {
	case 'daemon':
		await daemonCommand();
		break;
	case 'status':
		await statusCommand();
		break;
	case 'watch':
		await watchCommand();
		break;
	case 'mute':
	case 'unmute':
	case 'toggle':
	case 'cancel':
		await simple(command);
		break;
	case 'say':
		await sayCommand();
		break;
	case 'welcome':
		await showAnswer((c) => c.call('welcome'));
		break;
	case 'allow':
	case 'deny':
		await answerCommand(command === 'allow');
		break;
	case 'mcp':
		await mcpCommand();
		break;
	case 'history':
		await historyCommand();
		break;
	case 'speakers':
		await speakersCommand();
		break;
	case 'setup':
		await setupCommand();
		break;
	case 'doctor':
		await doctorCommand();
		break;
	case 'service':
		serviceCommand();
		break;
	case 'help':
	case '--help':
	case '-h':
		out(HELP);
		break;
	case '--version':
	case 'version': {
		const { VERSION } = await import('./engine/daemon.ts');
		out(VERSION);
		break;
	}
	default:
		fail(`Unknown command "${command}".\n\n${HELP}`);
}
