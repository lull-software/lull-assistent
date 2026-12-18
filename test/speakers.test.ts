import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	createSpeakerList,
	echoOutput,
	findOutputs,
	listSpeakers,
	parseSinks,
	playOn
} from '../src/engine/speakers.ts';

// From pw-dump on PipeWire 1.6.12, trimmed to the fields the parser reads, with the serial
// number and the Bluetooth address replaced. The configured default is a Bluetooth speaker
// that is switched off, so PipeWire plays on the analog output instead.

const SCARLETT = 'alsa_output.usb-Focusrite_Scarlett_4i4_4th_Gen_0000000000-00.analog-surround-21';
const ANALOG = 'alsa_output.pci-0000_31_00.4.analog-stereo';
const HDMI = 'alsa_output.pci-0000_2f_00.1.hdmi-stereo-extra3';
const node = (id: number, props: Record<string, string>) => ({
	id,
	type: 'PipeWire:Interface:Node',
	info: { props }
});

const DUMP = [
	node(29, { 'node.name': 'Dummy-Driver' }),
	{
		id: 40,
		type: 'PipeWire:Interface:Metadata',
		props: { 'metadata.name': 'default' },
		metadata: [
			{
				subject: 0,
				key: 'default.configured.audio.sink',
				type: 'Spa:String:JSON',
				value: { name: 'bluez_output.00_00_00_00_00_00.1' }
			},
			{
				subject: 0,
				key: 'default.audio.sink',
				type: 'Spa:String:JSON',
				value: { name: ANALOG }
			}
		]
	},
	node(59, {
		'media.class': 'Audio/Sink',
		'node.name': SCARLETT,
		'node.description': 'Scarlett 4i4 4th Gen Analog Surround 2.1',
		'node.nick': 'Scarlett 4i4 4th Gen'
	}),
	node(60, {
		'media.class': 'Audio/Source',
		'node.name': 'alsa_input.usb-Focusrite_Scarlett_4i4_4th_Gen_0000000000-00.analog-surround-21',
		'node.description': 'Scarlett 4i4 4th Gen Analog Surround 2.1',
		'node.nick': 'Scarlett 4i4 4th Gen'
	}),
	node(46, {
		'media.class': 'Audio/Sink',
		'node.name': ANALOG,
		'node.description': 'Starship/Matisse HD Audio Controller Analog Stereo',
		'node.nick': 'ALC1220 Analog'
	}),
	node(76, {
		'media.class': 'Stream/Input/Audio',
		'node.name': 'pw-record',
		'node.description': 'Lull Sail'
	}),
	node(121, { 'media.class': 'Stream/Output/Audio', 'node.name': 'spotify' }),
	node(33, {
		'media.class': 'Audio/Sink',
		'node.name': HDMI,
		'node.description': 'Navi 48 HDMI/DP Audio Controller Digital Stereo (HDMI 4)',
		'node.nick': 'HDMI 3'
	})
];

let dir: string;
let PATH: string | undefined;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lull-speakers-'));
	PATH = process.env.PATH;
});
afterEach(() => {
	process.env.PATH = PATH;
	fs.rmSync(dir, { recursive: true, force: true });
});

/** A pw-dump on PATH that prints the dump, or fails. */
function pipewire(dump: object[] | null = DUMP) {
	fs.writeFileSync(path.join(dir, 'dump.json'), JSON.stringify(dump));
	const script = dump ? `cat "${dir}/dump.json"` : 'echo "no connection" >&2; exit 1';
	fs.writeFileSync(path.join(dir, 'pw-dump'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
	process.env.PATH = `${dir}:${PATH}`;
}

describe('output devices', () => {
	it('lists the outputs from pw-dump, with the default PipeWire plays on now', () => {
		expect(parseSinks(DUMP)).toEqual([
			{
				name: SCARLETT,
				description: 'Scarlett 4i4 4th Gen Analog Surround 2.1',
				default: false,
				connected: true
			},
			{
				name: ANALOG,
				description: 'Starship/Matisse HD Audio Controller Analog Stereo',
				default: true,
				connected: true
			},
			{
				name: HDMI,
				description: 'Navi 48 HDMI/DP Audio Controller Digital Stereo (HDMI 4)',
				default: false,
				connected: true
			}
		]);
	});

	it('names an output by its nickname or node name when it has no description', () => {
		const bare = [
			node(1, { 'media.class': 'Audio/Sink', 'node.name': 'b', 'node.nick': 'Kitchen' }),
			node(2, { 'media.class': 'Audio/Duplex', 'node.name': 'a' })
		];
		expect(parseSinks(bare).map((s) => s.description)).toEqual(['Kitchen', 'a']);
		expect(parseSinks({ error: 'not a list' })).toEqual([]);
	});

	it('keeps a picked device that was switched off in the list, by the name it had', async () => {
		const list = createSpeakerList();
		const unknown = 'bluez_output.00_00_00_00_00_00.1';
		pipewire();
		expect((await list([SCARLETT, unknown])).map((s) => [s.description, s.connected])).toEqual([
			[unknown, false],
			['Navi 48 HDMI/DP Audio Controller Digital Stereo (HDMI 4)', true],
			['Scarlett 4i4 4th Gen Analog Surround 2.1', true],
			['Starship/Matisse HD Audio Controller Analog Stereo', true]
		]);
		pipewire(DUMP.filter((o) => o.id !== 59));
		expect(await list([SCARLETT])).toContainEqual({
			name: SCARLETT,
			description: 'Scarlett 4i4 4th Gen Analog Surround 2.1',
			default: false,
			connected: false
		});
	});
});

describe('where Sail plays', () => {
	it('plays on every picked device that is connected, or the default output when none is picked', async () => {
		pipewire();
		expect(await playOn([])).toEqual([null]);
		expect(await playOn([SCARLETT, HDMI])).toEqual([SCARLETT, HDMI]);
		expect(await playOn(['bluez_output.00_00_00_00_00_00.1', SCARLETT])).toEqual([SCARLETT]);
	});

	it('plays on the default output when no picked device is connected', async () => {
		pipewire();
		expect(await playOn(['bluez_output.00_00_00_00_00_00.1'])).toEqual([null]);
	});

	it('plays on the default output when PipeWire cannot list the devices', async () => {
		process.env.PATH = dir;
		await expect(listSpeakers()).rejects.toThrow('Sail needs PipeWire (pw-dump).');
		expect(await playOn([SCARLETT])).toEqual([null]);
		pipewire(null);
		await expect(listSpeakers()).rejects.toThrow(/pw-dump failed/);
		expect(await playOn([SCARLETT])).toEqual([null]);
	});
});

describe('whether the microphone hears Sail', () => {
	// The Bluetooth headphones and their device, from the same pw-dump, address replaced.
	const PHONES = 'bluez_output.00_00_00_00_00_00.1';
	const WORN = [
		...DUMP,
		{
			id: 108,
			type: 'PipeWire:Interface:Device',
			info: {
				props: {
					'device.api': 'bluez5',
					'device.description': 'Nothing Headphone (1)',
					'device.form-factor': 'headset',
					'device.icon-name': 'audio-headset-bluetooth',
					'media.class': 'Audio/Device'
				}
			}
		},
		node(101, {
			'media.class': 'Audio/Sink',
			'node.name': PHONES,
			'node.description': 'Nothing Headphone (1)',
			'device.id': 108 as unknown as string
		})
	];

	it('knows headphones from their device, and the default output as well as picked ones', async () => {
		pipewire(WORN);
		expect(await findOutputs([PHONES])).toEqual({ targets: [PHONES], heard: [] });
		expect(await findOutputs([PHONES, SCARLETT])).toEqual({
			targets: [PHONES, SCARLETT],
			heard: [SCARLETT]
		});
		expect(await findOutputs([])).toEqual({ targets: [null], heard: [ANALOG] });
		const phonesDefault = WORN.map((o) =>
			o.type === 'PipeWire:Interface:Metadata'
				? { ...o, metadata: [{ key: 'default.audio.sink', value: { name: PHONES } }] }
				: o
		);
		pipewire(phonesDefault);
		expect(await findOutputs([])).toEqual({ targets: [null], heard: [] });
	});

	it('does not hear the output whose echo Sail removes', async () => {
		const cancelling = [
			...WORN,
			node(130, { 'media.class': 'Stream/Input/Audio', 'node.name': 'lull-sail.echo.reference' }),
			{
				id: 131,
				type: 'PipeWire:Interface:Link',
				info: { 'output-node-id': 59, 'input-node-id': 130 }
			}
		];
		pipewire(cancelling);
		expect(await findOutputs([PHONES, SCARLETT])).toMatchObject({ heard: [] });
		expect(await findOutputs([SCARLETT, HDMI])).toMatchObject({ heard: [HDMI] });
		expect(await findOutputs([])).toMatchObject({ heard: [ANALOG] });
	});

	it('removes the echo of the first output the microphone can hear, never of headphones', async () => {
		pipewire(WORN);
		expect(await echoOutput([PHONES, HDMI, SCARLETT])).toBe(HDMI);
		expect(await echoOutput([PHONES])).toBe(null);
		expect(await echoOutput([])).toBe(ANALOG);
		pipewire(
			WORN.map((o) =>
				o.type === 'PipeWire:Interface:Metadata'
					? { ...o, metadata: [{ key: 'default.audio.sink', value: { name: PHONES } }] }
					: o
			)
		);
		expect(await echoOutput([])).toBe(null);
	});

	it('assumes it can when PipeWire does not answer', async () => {
		pipewire(null);
		expect(await findOutputs([PHONES])).toEqual({ targets: [null], heard: ['default'] });
	});
});
