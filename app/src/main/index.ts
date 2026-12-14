import { app, BrowserWindow, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, DaemonError, type Client } from '../../../src/client.ts';
import type { ServerEvent, Status } from '../../../src/core/protocol.ts';
import { paths } from '../../../src/engine/paths.ts';
import { childEnv, onPath } from '../../../src/engine/proc.ts';
import { WINDOW_METHODS, type Connection } from '../api.ts';

// The main process: one window, a tray icon, and the connection to the daemon. The daemon runs
// on its own; closing the app never stops it.

const out = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(out, '..');
const repo = path.resolve(appDir, '..');
const icon = nativeImage.createFromPath(path.join(appDir, 'resources/icon.png'));

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let client: Client | null = null;
let connection: Connection = { state: 'connecting' };
let lastStatus: Status | null = null;
let retry: NodeJS.Timeout | undefined;
let connecting: Promise<void> | null = null;

function send(channel: string, payload: unknown) {
	if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function setConnection(next: Connection) {
	if (JSON.stringify(next) === JSON.stringify(connection)) return;
	connection = next;
	send('lull:connection', next);
	updateTray();
}

function offline(reason: string) {
	setConnection({ state: 'offline', reason, canStart: daemonCommand() !== null });
}

/** How to start the daemon: the installed command, or this checkout's source with Node. */
function daemonCommand(): [string, string[]] | null {
	const installed = onPath('lull-assistent');
	if (installed) return [installed, ['daemon']];
	const node = onPath('node');
	const cli = path.join(repo, 'src/cli.ts');
	return node && fs.existsSync(cli) ? [node, [cli, 'daemon']] : null;
}

/** Connects once; calls made while connecting share the attempt. */
function connectToDaemon(): Promise<void> {
	connecting ??= attempt().finally(() => (connecting = null));
	return connecting;
}

async function attempt() {
	clearTimeout(retry);
	if (client) return;
	try {
		const c = await connect(paths.socket);
		client = c;
		c.onEvent((event: ServerEvent) => {
			if (event.event === 'status') {
				lastStatus = event.data;
				updateTray();
			}
			send('lull:event', event);
		});
		c.onClose(() => {
			client = null;
			lastStatus = null;
			offline('It stopped. Start it again to listen.');
			retry = setTimeout(connectToDaemon, 2000);
		});
		lastStatus = await c.call('subscribe');
		send('lull:event', { event: 'status', data: lastStatus });
		setConnection({ state: 'connected' });
	} catch (e) {
		client = null;
		if (connection.state !== 'starting') {
			// Not running is the normal case: keep the reason already shown, such as "It stopped."
			const notRunning = e instanceof DaemonError && e.code === 'not_running';
			offline(
				notRunning
					? connection.state === 'offline'
						? connection.reason
						: ''
					: (e as Error).message
			);
		}
		retry = setTimeout(connectToDaemon, 2000);
	}
}

async function startDaemon() {
	const command = daemonCommand();
	if (!command)
		throw new Error('lull-assistent was not found. The README has the steps to install it.');
	setConnection({ state: 'starting' });
	const child = spawn(command[0], command[1], { detached: true, stdio: 'ignore', env: childEnv() });
	let exited = false;
	child.on('error', () => (exited = true));
	child.on('exit', () => (exited = true));
	child.unref();
	// Loading the speech models takes a few seconds; the socket opens after that.
	for (let i = 0; i < 80 && !client && !exited; i++) {
		await new Promise((r) => setTimeout(r, 250));
		await connectToDaemon();
	}
	// It may have exited because another copy was already running.
	if (!client) await connectToDaemon();
	if (!client) offline('It did not start. Run lull-assistent doctor in a terminal to see why.');
}

function showWindow() {
	if (!win || win.isDestroyed()) return createWindow();
	win.show();
	win.focus();
}

function updateTray() {
	if (!tray) return;
	const connected = connection.state === 'connected' && lastStatus;
	const muted = lastStatus?.muted ?? false;
	tray.setToolTip(
		!connected
			? 'Lull assistent is not running'
			: muted
				? 'Lull assistent: muted'
				: 'Lull assistent: listening'
	);
	tray.setContextMenu(
		Menu.buildFromTemplate([
			{ label: 'Open Lull assistent', click: showWindow },
			{
				label: muted ? 'Unmute' : 'Mute',
				enabled: Boolean(connected),
				click: () => void client?.call('toggle')
			},
			{ type: 'separator' },
			{ label: 'Quit', click: () => app.quit() }
		])
	);
}

function createWindow() {
	win = new BrowserWindow({
		width: 1040,
		height: 720,
		minWidth: 360,
		minHeight: 520,
		title: 'Lull assistent',
		icon,
		backgroundColor: '#0a0a0b',
		autoHideMenuBar: true,
		show: false,
		webPreferences: {
			preload: path.join(out, 'preload.cjs'),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false
		}
	});
	win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	win.webContents.on('will-navigate', (event) => event.preventDefault());
	win.once('ready-to-show', () => win?.show());
	win.on('closed', () => (win = null));
	void win.loadFile(path.join(out, 'renderer/index.html'));
}

const allowed = new Set<string>(WINDOW_METHODS);

ipcMain.handle('lull:call', async (_event, method: string, params: unknown) => {
	if (!allowed.has(method)) throw new Error(`Unknown method ${method}`);
	if (!client) throw new Error('Lull assistent is not running.');
	const call = client.call.bind(client) as (
		method: string,
		...params: unknown[]
	) => Promise<unknown>;
	return params === undefined ? call(method) : call(method, params);
});
ipcMain.handle('lull:connection', () => connection);
ipcMain.handle('lull:start', () => startDaemon());
ipcMain.handle('lull:open', async (_event, target: string) => {
	// Only notes and folders that exist; never a URL or a program.
	if (typeof target !== 'string' || !path.isAbsolute(target) || !fs.existsSync(target)) return;
	const isNote = target.endsWith('.md') && fs.statSync(target).isFile();
	if (!isNote && !fs.statSync(target).isDirectory()) return;
	await shell.openPath(target);
});
ipcMain.handle('lull:open-link', async (_event, url: string) => {
	if (typeof url === 'string' && URL.parse(url)?.protocol === 'https:')
		await shell.openExternal(url);
});

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	app.on('second-instance', showWindow);
	app.on('window-all-closed', () => app.quit());
	void app.whenReady().then(() => {
		Menu.setApplicationMenu(null);
		try {
			tray = new Tray(icon.resize({ width: 22, height: 22 }));
			tray.on('click', showWindow);
		} catch {
			tray = null;
		}
		updateTray();
		createWindow();
		void connectToDaemon();
	});
}
