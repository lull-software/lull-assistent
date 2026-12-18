import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { onPath } from './proc.ts';

// PipeWire's echo canceller, in a pipewire process of Sail's own. It takes the microphone and
// what one output plays, and gives the microphone without that sound.

export const ECHO_SOURCE = 'lull-sail.echo';
export const ECHO_REFERENCE = 'lull-sail.echo.reference';

const READY_MS = 3000;

/** A null microphone follows the default one. */
export function cancellerConfig(mic: string | null, output: string): string {
	const target = (name: string | null) => (name ? ` target.object = ${JSON.stringify(name)}` : '');
	return `context.spa-libs = {
    audio.convert.* = audioconvert/libspa-audioconvert
    support.*       = support/libspa-support
}
context.modules = [
    { name = libpipewire-module-rt args = {} flags = [ ifexists nofail ] }
    { name = libpipewire-module-protocol-native }
    { name = libpipewire-module-client-node }
    { name = libpipewire-module-adapter }
    { name = libpipewire-module-echo-cancel
        args = {
            library.name = aec/libspa-aec-webrtc
            monitor.mode = true
            audio.channels = 1
            audio.position = [ MONO ]
            aec.args = { webrtc.noise_suppression = false webrtc.gain_control = false }
            capture.props = { node.name = "lull-sail.echo.mic" application.name = "Lull Sail"${target(mic)} }
            source.props = { node.name = "${ECHO_SOURCE}" node.description = "Lull Sail (echo removed)" priority.session = 0 }
            sink.props = { node.name = "${ECHO_REFERENCE}" application.name = "Lull Sail" node.passive = true${target(output)} }
        }
    }
]
`;
}

export interface Canceller {
	exited: Promise<void>;
	stop(): void;
}

/**
 * Starts the canceller and waits until its microphone is there to record. Rejects when PipeWire
 * has no echo canceller or it did not come up.
 */
export async function startCanceller(
	mic: string | null,
	output: string,
	file: string
): Promise<Canceller> {
	if (!onPath('pipewire') || !onPath('pw-link')) throw new Error('no pipewire or pw-link');
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.writeFileSync(file, cancellerConfig(mic, output), { mode: 0o600 });
	// The shell stops the canceller when Sail's end of the pipe closes, even if Sail is killed.
	const child = spawn(
		'sh',
		['-c', 'exec 3<&0; pipewire -c "$1" & p=$!; { read -r _ <&3; kill $p; } & wait $p', 'sh', file],
		{ stdio: ['pipe', 'ignore', 'pipe'] }
	);
	let stderr = '';
	child.stderr!.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
	let alive = true;
	const exited = new Promise<void>((resolve) => {
		child.on('error', () => resolve());
		child.on('exit', () => resolve());
	}).then(() => {
		alive = false;
	});
	const stop = () => child.stdin!.end();
	const until = Date.now() + READY_MS;
	while (alive && Date.now() < until) {
		if (await hasSource()) return { exited, stop };
		await new Promise((r) => setTimeout(r, 100));
	}
	stop();
	const said = stderr.split('\n').find((l) => l.startsWith('[E]') && !l.includes('rtkit'));
	throw new Error(
		said?.replace(/^.*?\(\)\] (0x[0-9a-f]+: )?/, '') ??
			(alive ? 'it did not start in time' : 'pipewire stopped')
	);
}

function hasSource(): Promise<boolean> {
	return new Promise((resolve) =>
		execFile('pw-link', ['-o'], { timeout: 1000 }, (error, stdout) =>
			resolve(!error && stdout.split('\n').some((l) => l.startsWith(`${ECHO_SOURCE}:`)))
		)
	);
}
