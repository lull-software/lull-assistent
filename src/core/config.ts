import type { MachineSettings } from './machine.ts';
import { PROVIDERS, type ProviderId } from './types.ts';
import { normalize, wakeWords } from './phrases.ts';

/** A speech model that runs inside the daemon (sherpa-onnx), or whisper.cpp's server on the GPU. */
export type SpeechConfig =
	| { engine: 'moonshine-tiny-en' | 'moonshine-base-en' | 'parakeet-v3'; threads: number }
	| {
			engine: 'whisper.cpp';
			/** whisper-server, found on PATH when it is just a name. */
			server: string;
			model: 'whisper-large-v3-turbo' | 'whisper-small' | 'whisper-base';
			/** A language code such as 'en' or 'nl', or 'auto'. */
			language: string;
			threads: number;
	  };

/** Whether a listening model understands Dutch. Moonshine is English only. */
export function hearsDutch(listen: SpeechConfig): boolean {
	return listen.engine === 'parakeet-v3' || listen.engine === 'whisper.cpp';
}

/** Supertonic 3's preset voices, in the order of its speaker ids. */
export const VOICES = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5'] as const;
export type VoiceId = (typeof VOICES)[number];

export const VOICE_MODEL = 'supertonic-3';
export const SPEED_RANGE = { min: 0.85, max: 1.3 } as const;

/** An MCP server Claude may use when it answers. Claude Code starts it for each request. */
export interface McpServer {
	command: string;
	args: string[];
	env: Record<string, string>;
	enabled: boolean;
	/** Tools that run without asking, such as tools that only read. Every other tool asks first. */
	allow: string[];
}

export interface Config {
	/** Names the assistant answers to. After a greeting, "Sail" also matches sale, sell, ... */
	wakeWords: string[];
	provider: ProviderId;
	providers: {
		claude: {
			command: string;
			model: string;
			tools: string[];
			/** Keep a Claude Code started for the next question. */
			ready: boolean;
		};
		codex: { command: string; model: string | null };
		antigravity: { command: string; model: string | null };
	};
	/** Transcribes every stretch of speech while idle. Cheap. */
	listen: SpeechConfig;
	/** Transcribes a request again before it is sent. Null reuses the listening transcript. */
	request: SpeechConfig | null;
	/** The local "dumb" model that decides whether a sentence is for the assistant. */
	gate: {
		/** 'ollama' for Ollama's own API, 'openai' for any OpenAI-compatible server. */
		api: 'ollama' | 'openai';
		url: string;
		/** Null turns the model off: only the wake word and the idea phrases trigger. */
		model: string | null;
		/** How long Ollama keeps the model loaded between calls. */
		keepAlive: string;
	};
	ideasDir: string;
	/** Finished requests kept in the history file. 0 keeps none. */
	historySize: number;
	timing: Omit<MachineSettings, 'wake' | 'provider' | 'speak' | 'talkOver'>;
	sounds: boolean;
	notifications: boolean;
	speak: {
		/** Say the answer to a spoken request. Typed requests stay quiet. */
		enabled: boolean;
		voice: VoiceId;
		/** 1 is the voice's own pace, 1.25 a quarter faster. */
		speed: number;
		threads: number;
		/** Talking over the voice pauses it. Only on headphones, or with the echo cancelled. */
		talkOver: boolean;
	};
	/** A PipeWire source name, or null for the default microphone. */
	microphone: string | null;
	/** PipeWire sink names Sail talks and chimes on, all at once. Empty plays on the default output. */
	speakers: string[];
	startMuted: boolean;
	/** What Sail says once after the computer starts. Nothing while `items` is empty. */
	welcome: {
		enabled: boolean;
		/** One thing each, in the user's words, such as "The weather in Antwerp". */
		items: string[];
	};
	tools: {
		/** MCP servers by name, in Claude Code's format plus `enabled` and `allow`. */
		servers: Record<string, McpServer>;
		/** Markdown and text files Claude may read. A path in the home folder starts with ~/. */
		files: string[];
		t3: boolean;
		desktop: boolean;
	};
}

export const DEFAULT_CONFIG: Config = {
	wakeWords: ['sail'],
	provider: 'claude',
	providers: {
		claude: { command: 'claude', model: 'sonnet', tools: ['WebSearch', 'WebFetch'], ready: true },
		codex: { command: 'codex', model: null },
		antigravity: { command: 'agy', model: null }
	},
	listen: { engine: 'moonshine-tiny-en', threads: 1 },
	request: null,
	gate: {
		api: 'ollama',
		url: 'http://127.0.0.1:11434',
		model: 'llama3.2:1b',
		keepAlive: '30m'
	},
	ideasDir: '~/Documents/Lull/Ideas',
	historySize: 500,
	timing: {
		endSilenceMs: 1400,
		openerWaitMs: 7000,
		maxCaptureMs: 60_000,
		followUpMs: 8000,
		conversationMs: 5 * 60_000
	},
	sounds: true,
	notifications: true,
	speak: { enabled: true, voice: 'F1', speed: 1, threads: 2, talkOver: true },
	microphone: null,
	speakers: [],
	startMuted: false,
	welcome: { enabled: true, items: [] },
	tools: { servers: {}, files: [], t3: false, desktop: false }
};

/** `noEcho`: the voice plays where the microphone does not hear it. */
export function machineSettings(
	config: Config,
	canSpeak: boolean,
	noEcho = false
): MachineSettings {
	return {
		wake: wakeWords(config.wakeWords),
		provider: config.provider,
		speak: config.speak.enabled && canSpeak,
		talkOver: config.speak.talkOver && noEcho,
		...config.timing
	};
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/** Lays the user's JSON over the defaults. Values of the wrong type are skipped and reported. */
export function parseConfig(raw: unknown): { config: Config; problems: string[] } {
	const problems: string[] = [];
	const merged = merge(DEFAULT_CONFIG as unknown as Json, raw, '', problems) as unknown as Config;
	if (!PROVIDERS.includes(merged.provider)) {
		problems.push(`provider: "${merged.provider}" is not one of ${PROVIDERS.join(', ')}`);
		merged.provider = DEFAULT_CONFIG.provider;
	}
	const isName = (w: unknown) => typeof w === 'string' && normalize(w) && w.trim().length <= 40;
	if (!merged.wakeWords.every(isName)) {
		problems.push('wakeWords: every entry must be a name of at most 40 characters');
		merged.wakeWords = DEFAULT_CONFIG.wakeWords;
	}
	const listen = parseSpeech(merged.listen, 'listen', problems);
	merged.listen = listen ?? DEFAULT_CONFIG.listen;
	merged.request = parseSpeech(merged.request, 'request', problems);
	merged.tools.servers = parseServers(merged.tools.servers, problems);
	if (!merged.tools.files.every((f) => typeof f === 'string' && /^(~\/|\/)/.test(f))) {
		problems.push('tools.files: every entry must be a path that starts with / or ~/');
		merged.tools.files = [];
	}
	if (!VOICES.includes(merged.speak.voice)) {
		problems.push(`speak.voice: "${merged.speak.voice}" is not one of ${VOICES.join(', ')}`);
		merged.speak.voice = DEFAULT_CONFIG.speak.voice;
	}
	const { min, max } = SPEED_RANGE;
	if (!(merged.speak.speed >= min && merged.speak.speed <= max)) {
		problems.push(`speak.speed: ${merged.speak.speed} is not between ${min} and ${max}`);
		merged.speak.speed = DEFAULT_CONFIG.speak.speed;
	}
	merged.speak.threads = Math.max(1, Math.floor(merged.speak.threads) || 1);
	if (!merged.speakers.every((s) => typeof s === 'string' && s.trim())) {
		problems.push('speakers: every entry must be the name of an output device');
		merged.speakers = [];
	}
	merged.speakers = [...new Set(merged.speakers)];
	const { items } = merged.welcome;
	const isItem = (i: unknown) => typeof i === 'string' && !!i.trim() && i.length <= 300;
	if (items.length > 12 || !items.every(isItem)) {
		problems.push('welcome.items: at most 12 lines of text, each at most 300 characters');
		merged.welcome.items = [];
	}
	return { config: merged, problems };
}

const SHERPA_ENGINES = ['moonshine-tiny-en', 'moonshine-base-en', 'parakeet-v3'] as const;
const WHISPER_MODELS = ['whisper-large-v3-turbo', 'whisper-small', 'whisper-base'] as const;
/** A second thread hears a sentence about 150 ms sooner, for a third more processor time. */
export const PARAKEET_THREADS = 2;

function parseSpeech(v: unknown, where: string, problems: string[]): SpeechConfig | null {
	if (v === null) return null;
	if (!isObject(v)) {
		problems.push(`${where}: expected an object or null`);
		return null;
	}
	const threads = typeof v.threads === 'number' && v.threads >= 1 ? Math.floor(v.threads) : null;
	if ((SHERPA_ENGINES as readonly unknown[]).includes(v.engine)) {
		const engine = v.engine as (typeof SHERPA_ENGINES)[number];
		return { engine, threads: threads ?? (engine === 'parakeet-v3' ? PARAKEET_THREADS : 1) };
	}
	if (v.engine === 'whisper.cpp') {
		const model = (WHISPER_MODELS as readonly unknown[]).includes(v.model)
			? (v.model as (typeof WHISPER_MODELS)[number])
			: 'whisper-large-v3-turbo';
		return {
			engine: 'whisper.cpp',
			server: typeof v.server === 'string' && v.server ? v.server : 'whisper-server',
			model,
			language: typeof v.language === 'string' && v.language ? v.language : 'auto',
			threads: threads ?? 4
		};
	}
	problems.push(
		`${where}.engine: "${String(v.engine)}" is not one of ${[...SHERPA_ENGINES, 'whisper.cpp'].join(', ')}`
	);
	return null;
}

/** Claude Code names tools mcp__<server>__<tool>, and "lull" is Sail's own server. */
const SERVER_NAME = /^[a-z][a-z0-9_-]{0,47}$/;

function parseServers(v: unknown, problems: string[]): Record<string, McpServer> {
	if (!isObject(v)) {
		problems.push('tools.servers: expected an object');
		return {};
	}
	const strings = (x: unknown): x is string[] =>
		Array.isArray(x) && x.every((i) => typeof i === 'string');
	const out: Record<string, McpServer> = {};
	for (const [name, s] of Object.entries(v)) {
		const where = `tools.servers.${name}`;
		if (!SERVER_NAME.test(name) || name === 'lull') {
			problems.push(`${where}: use lower case letters, digits, - and _ ("lull" is taken)`);
			continue;
		}
		if (!isObject(s) || typeof s.command !== 'string' || !s.command.trim()) {
			problems.push(`${where}: needs a command`);
			continue;
		}
		const env = isObject(s.env) ? s.env : {};
		if (!Object.values(env).every((x) => typeof x === 'string')) {
			problems.push(`${where}.env: every value must be text`);
			continue;
		}
		if (
			(s.args !== undefined && !strings(s.args)) ||
			(s.allow !== undefined && !strings(s.allow))
		) {
			problems.push(`${where}: args and allow must be lists of text`);
			continue;
		}
		out[name] = {
			command: s.command,
			args: s.args ?? [],
			env: env as Record<string, string>,
			enabled: s.enabled !== false,
			allow: s.allow ?? []
		};
	}
	return out;
}

/** Settings replaced as a whole rather than merged key by key. */
const WHOLE = new Set([
	'listen',
	'request',
	'gate.model',
	'microphone',
	'providers.codex.model',
	'providers.antigravity.model',
	'tools.servers'
]);

function merge(base: Json, over: unknown, at: string, problems: string[]): Json {
	if (over === undefined) return structuredClone(base);
	if (!isObject(over)) {
		problems.push(`${at || 'config'}: expected an object`);
		return structuredClone(base);
	}
	const out: Json = structuredClone(base);
	for (const [key, value] of Object.entries(over)) {
		const where = at ? `${at}.${key}` : key;
		if (!(key in base)) {
			problems.push(`${where}: unknown setting, ignored`);
			continue;
		}
		const current = base[key];
		if (WHOLE.has(where)) {
			out[key] = structuredClone(value);
		} else if (isObject(current)) {
			out[key] = merge(current, value, where, problems);
		} else if (Array.isArray(current) ? Array.isArray(value) : typeof value === typeof current) {
			out[key] = structuredClone(value);
		} else {
			problems.push(
				`${where}: expected ${Array.isArray(current) ? 'a list' : typeof current}, ignored`
			);
		}
	}
	return out;
}
