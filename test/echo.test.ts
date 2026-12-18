import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cancellerConfig, startCanceller } from '../src/engine/echo.ts';

let dir: string;
let PATH: string | undefined;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-echo-'));
	PATH = process.env.PATH;
});
afterEach(() => {
	process.env.PATH = PATH;
	fs.rmSync(dir, { recursive: true, force: true });
});

// What pipewire 1.6.12 prints when the echo canceller's library is missing.
const MISSING = [
	'[E][09:26:21.360855] mod.rt       | [     module-rt.c:  295 pw_rtkit_bus_get()] Failed to connect to session bus',
	'[E][09:26:21.361479] mod.echo-cancel | [module-echo-canc: 1510 pipewire__module_init()] aec plugin audio.aec not available library.name aec/libspa-aec-webrtc',
	'[E][09:26:21.361513] pw.conf      | [          conf.c:  607 load_module()] 0x5580e9f5ca80: could not load mandatory module "libpipewire-module-echo-cancel": No such file or directory'
];

/** A pipewire on PATH that keeps its config and runs until stopped, and a pw-link that sees it. */
function standIn(works = true) {
	const pipewire = works
		? `echo $$ > "${dir}/pid"\ncp "$2" "${dir}/seen.conf"\nexec sleep 60`
		: `printf '%s\\n' ${MISSING.map((l) => `'${l}'`).join(' ')} >&2\nexit 254`;
	fs.writeFileSync(path.join(dir, 'pipewire'), `#!/bin/sh\n${pipewire}\n`, { mode: 0o755 });
	fs.writeFileSync(
		path.join(dir, 'pw-link'),
		`#!/bin/sh\n[ -f "${dir}/pid" ] && echo lull-sail.echo:capture_MONO\n`,
		{ mode: 0o755 }
	);
	process.env.PATH = `${dir}:${PATH}`;
}

const pid = () => Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
const alive = (p: number) => {
	try {
		process.kill(p, 0);
		return true;
	} catch {
		return false;
	}
};
async function until(check: () => boolean) {
	for (let i = 0; i < 50 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
	expect(check()).toBe(true);
}

describe('the echo canceller', () => {
	it('takes the output by name, and the microphone by name or the default', () => {
		const named = cancellerConfig('alsa_input.usb-Focusrite', 'alsa_output.usb-Focusrite');
		expect(named).toContain('target.object = "alsa_input.usb-Focusrite"');
		expect(named).toContain('target.object = "alsa_output.usb-Focusrite"');
		expect(cancellerConfig(null, 'room').match(/target\.object/g)).toHaveLength(1);
	});

	it('starts once its microphone is there, and stops', async () => {
		standIn();
		const canceller = await startCanceller('mic', 'room', path.join(dir, 'run', 'echo.conf'));
		expect(alive(pid())).toBe(true);
		expect(fs.readFileSync(path.join(dir, 'seen.conf'), 'utf8')).toContain(
			'target.object = "room"'
		);
		canceller.stop();
		await canceller.exited;
		await until(() => !alive(pid()));
	});

	it('stops when Sail is killed', async () => {
		standIn();
		const echo = JSON.stringify(path.resolve('src/engine/echo.ts'));
		const file = JSON.stringify(path.join(dir, 'echo.conf'));
		const sail = spawn(
			process.execPath,
			[
				'--input-type=module',
				'-e',
				`import { startCanceller } from ${echo};
				await startCanceller(null, 'room', ${file});
				console.log('ready');
				setInterval(() => {}, 1000);`
			],
			{ stdio: ['ignore', 'pipe', 'inherit'] }
		);
		await new Promise((r) => sail.stdout.once('data', r));
		expect(alive(pid())).toBe(true);
		sail.kill('SIGKILL');
		await until(() => !alive(pid()));
	});

	it('says why when PipeWire has no echo canceller', async () => {
		standIn(false);
		await expect(startCanceller(null, 'room', path.join(dir, 'echo.conf'))).rejects.toThrow(
			'aec plugin audio.aec not available library.name aec/libspa-aec-webrtc'
		);
	});
});
