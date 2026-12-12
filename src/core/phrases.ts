// Fixed phrases the assistant reacts to without asking a model. Everything here works on
// normalized text: lower case, no accents, no punctuation, single spaces.

export function normalize(text: string): string {
	return text
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9' ]+/g, ' ')
		.replace(/'/g, '')
		.replace(/\s+/g, ' ')
		.trim();
}

export function words(text: string): string[] {
	const n = normalize(text);
	return n ? n.split(' ') : [];
}

/** Words that may come before the wake word: "hey Lull", "okay Lull", "hé Lull". */
const GREETINGS = new Set([
	'hey',
	'hi',
	'hello',
	'hallo',
	'okay',
	'ok',
	'oke',
	'zeg',
	'ho',
	'oh',
	'yo',
	'so',
	'he',
	'hee',
	'hoi',
	'ay',
	'eh',
	'hay',
	'a'
]);

/**
 * Spellings the speech models produce for "Lull". Measured on 168 synthetic clips: the models
 * wrote lull, lol and lul most of the time (docs/benchmarks.md).
 */
const LULL_ALIASES = ['lull', 'lul', 'lol', 'loll', 'lulu', 'lall', 'lulls', 'lo'];
/**
 * Spellings of "Lull" that are everyday Dutch words. With Dutch on, "lol" and "lul" count only
 * after a greeting, and "hallo" is only a greeting.
 */
const DUTCH_WORDS = new Set(['lul', 'lol', 'lo', 'hallo']);
/** Spellings that are also common words, so only the local model may treat them as the name. */
const LULL_WEAK = [
	'hel',
	'heel',
	'helo',
	'halolo',
	'low',
	'law',
	'log',
	'well',
	'whoa',
	'halo',
	'hallo',
	'halal',
	'hello',
	'little',
	'lil',
	'lou',
	'loo',
	'louth',
	'long'
];

/** Short forms that speech models write for spoken words, so "Mr. AI" is mister AI. */
const SHORT_FORMS: Record<string, string> = {
	mr: 'mister',
	mrs: 'missus',
	ms: 'miss',
	dr: 'doctor'
};

export function nameWords(text: string): string[] {
	const out: string[] = [];
	let spelling = false;
	for (const raw of words(text)) {
		const plain = raw.replace(/([a-z])\1{2,}/g, '$1');
		const w = SHORT_FORMS[plain] ?? plain;
		const letter = /^[a-z]$/.test(w);
		if (letter && spelling) out[out.length - 1] += w;
		else out.push(w);
		spelling = letter;
	}
	return out;
}

export interface WakeWords {
	/** Names, and spellings that count as a name on their own, as words joined by spaces. */
	strong: Set<string>;
	/**
	 * Spellings that count as the name only after a greeting ("hé lul"). Alone at the start they
	 * are everyday Dutch words ("Lol, dat was grappig", "lul niet zo"), so there only the local
	 * model may take them. Empty unless the listening model hears Dutch.
	 */
	greeted: Set<string>;
	/** Spellings that only make the local model look closer. */
	weak: Set<string>;
	/** Names of five letters or more, without spaces. A spelling close to one makes the model look. */
	near: string[];
	/** The shape of a misheard "Lull" right after a greeting ("hey Lowe"). Only makes the model look. */
	fuzzy: RegExp | null;
	longest: number;
}

export function wakeWords(configured: string[], { dutch = false } = {}): WakeWords {
	const strong = new Set<string>();
	const greeted = new Set<string>();
	const weak = new Set<string>();
	const near: string[] = [];
	let fuzzy: RegExp | null = null;
	for (const raw of configured) {
		const w = nameWords(raw);
		while (w.length > 1 && GREETINGS.has(w[0]!)) w.shift();
		const name = w.join(' ');
		if (!name) continue;
		strong.add(name);
		if (name === 'lull') {
			for (const a of LULL_ALIASES) (dutch && DUTCH_WORDS.has(a) ? greeted : strong).add(a);
			for (const a of LULL_WEAK) if (!(dutch && DUTCH_WORDS.has(a))) weak.add(a);
			fuzzy = /^l[aeiouy][a-z]{0,2}$/;
		} else if (w.join('').length >= 5) near.push(w.join(''));
	}
	for (const s of strong) {
		greeted.delete(s);
		weak.delete(s);
	}
	const all = [...strong, ...greeted, ...weak];
	const longest = Math.max(1, ...all.map((s) => s.split(' ').length));
	return { strong, greeted, weak, near, fuzzy, longest };
}

export function spokenNames(configured: string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of configured) {
		const typed = raw.trim().split(/\s+/);
		while (typed.length > 1 && GREETINGS.has(normalize(typed[0]!))) typed.shift();
		const key = nameWords(typed.join(' ')).join(' ');
		if (!key || seen.has(key)) continue;
		seen.add(key);
		out.push(key === 'lull' ? 'Lull' : typed.join(' '));
	}
	return out;
}

export function displayName(configured: string[]): string {
	return spokenNames(configured).find((n) => n !== 'Lull') ?? 'Lull';
}

export interface WakeHit {
	/** The words after the wake word. */
	rest: string[];
}

export function findWake(text: string, wake: WakeWords): WakeHit | null {
	const w = nameWords(text);
	for (let i = 0; i < Math.min(w.length, 3); i++) {
		for (let n = wake.longest; n >= 1; n--) {
			const run = w.slice(i, i + n).join(' ');
			if (wake.strong.has(run) || (i > 0 && wake.greeted.has(run))) return { rest: w.slice(i + n) };
		}
		if (!GREETINGS.has(w[i]!)) return null;
	}
	return null;
}

const VOWELS = new Set('aeiouy');

/**
 * Edits from one spelling to the other, where one vowel standing for another is free. Speech
 * models swap vowels in names they do not know ("Jorvis", "Mr. Aye").
 */
function soundsApart(a: string, b: string): number {
	let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		for (let j = 1; j <= b.length; j++) {
			const x = a[i - 1]!;
			const y = b[j - 1]!;
			const swap = x === y || (VOWELS.has(x) && VOWELS.has(y)) ? 0 : 1;
			row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + swap);
		}
		prev = row;
	}
	return prev[b.length]!;
}

function nearName(spelling: string, name: string): boolean {
	const allowed = name.length >= 10 ? 2 : 1;
	return (
		Math.abs(spelling.length - name.length) <= allowed && soundsApart(spelling, name) <= allowed
	);
}

/** Words that may come before an idea opener ("hey, I got an idea"). */
const LEADS = new Set(['hey', 'hi', 'oh', 'okay', 'ok', 'so', 'yo', 'right', 'wait', 'here']);

/** Openers that announce an idea or a note, matched at the start (after an optional lead word). */
const IDEA_OPENERS: RegExp[] = [
	/^(?:i |ive |we |weve )(?:just )?(?:got|have|had|have got) (?:an|a|another|a new|a quick) idea\b/,
	/^(?:just )?got (?:an|a|another) idea\b/,
	/^(?:quick|new|random|small|crazy|wild|another) idea\b/,
	/^idea\b/,
	/^note to self\b/,
	/^(?:make|take) a note\b/,
	/^(?:write|jot|note) (?:this |that |it )?down\b/,
	/^ik heb (?:een |net een )?(?:goed |nieuw )?idee(?:tje)?\b/,
	/^(?:snel |nieuw )?idee(?:tje)?\b/,
	/^notitie voor (?:mezelf|mijzelf)\b/,
	/^noteer\b/,
	/^schrijf (?:even |dit |dat )*op\b/
];

/**
 * The words after an idea opener, or null when there is none. The opener may follow lead words
 * ("hey, I got an idea") and up to two words the speech model got wrong ("a law, I've got an idea").
 */
export function findIdeaOpener(rest: string[]): string[] | null {
	let start = 0;
	while (start < rest.length && LEADS.has(rest[start]!)) start++;
	for (let skip = 0; skip <= 2 && start + skip < rest.length; skip++) {
		const tail = rest.slice(start + skip).join(' ');
		for (const re of IDEA_OPENERS) {
			const m = re.exec(tail);
			if (m) return words(tail.slice(m[0].length));
		}
	}
	return null;
}

/** Words that make an utterance worth a look from the local model. */
const HINTS = new Set([
	'idea',
	'ideas',
	'idee',
	'note',
	'notes',
	'noteer',
	'remember',
	'remind',
	'onthoud',
	'onthouden',
	'notitie',
	'write',
	'schrijf',
	'assistant',
	'assistent'
]);

export function hasHint(text: string, wake: WakeWords): boolean {
	const w = words(text);
	if (w.some((x) => HINTS.has(x))) return true;
	const n = nameWords(text);
	for (let i = 0; i < Math.min(n.length, 3); i++) {
		for (let k = 1; k <= wake.longest + 1 && i + k <= n.length; k++) {
			const run = n.slice(i, i + k);
			const spaced = run.join(' ');
			if (wake.strong.has(spaced) || wake.greeted.has(spaced) || wake.weak.has(spaced)) return true;
			if (wake.near.some((name) => nearName(run.join(''), name))) return true;
		}
	}
	// "Hey Lowe, what is ...": a short l-word right after a greeting may be the name, misheard.
	const head = w.slice(0, 3);
	const { fuzzy } = wake;
	if (!fuzzy) return false;
	if (head.some((x, i) => i > 0 && GREETINGS.has(head[i - 1]!) && fuzzy.test(x))) return true;
	// "Heylul, what is ...": the speech model wrote the greeting and the name as one word.
	return /^(?:hey|hay|he|hi|hoi|ho|hallo|hello)l[aeiouy]?l?$/.test(head[0] ?? '');
}

const CANCEL = [
	'never mind',
	'nevermind',
	'cancel',
	'cancel that',
	'stop',
	'forget it',
	'forget that',
	'laat maar',
	'laat maar zitten',
	'stop maar',
	'vergeet het',
	'vergeet het maar',
	'annuleer',
	'annuleren'
];

/** A short utterance that only says "never mind". */
export function isCancel(text: string): boolean {
	const w = words(text).filter((x) => !GREETINGS.has(x));
	const n = w.join(' ');
	return w.length <= 4 && CANCEL.some((c) => n === c || n.startsWith(c + ' '));
}

const HUSH = new Set([
	'stop',
	'stop it',
	'stop please',
	'please stop',
	'stop talking',
	'quiet',
	'be quiet',
	'hush',
	'shh',
	'shush',
	'enough',
	'thats enough',
	'that is enough',
	'shut up',
	'cancel',
	'never mind',
	'nevermind',
	'stop maar',
	'hou op',
	'hou maar op',
	'stil',
	'wees stil',
	'genoeg',
	'zo is het genoeg',
	'laat maar',
	'ophouden',
	'zwijg'
]);

/**
 * "Stop" while Lull reads an answer aloud. The microphone hears Lull too, so the whole utterance
 * must say stop, or end with the name and stop ("... Lull, stop"): an answer that merely
 * contains the word must not cut itself off.
 */
export function isHush(text: string): boolean {
	const w = words(text);
	const plain = w.filter((x) => !GREETINGS.has(x) && !LULL_ALIASES.includes(x)).join(' ');
	if (HUSH.has(plain)) return true;
	const name = w.findLastIndex((x) => LULL_ALIASES.includes(x));
	return name >= 0 && HUSH.has(w.slice(name + 1).join(' '));
}

const CLOSERS = new Set([
	'thanks',
	'thank you',
	'thanks a lot',
	'thank you very much',
	'cool',
	'great',
	'perfect',
	'okay',
	'ok',
	'nice',
	'awesome',
	'got it',
	'all right',
	'alright',
	'oke',
	'dank je',
	'dank je wel',
	'dankjewel',
	'dank u',
	'dank u wel',
	'bedankt',
	'bedankt hoor',
	'top',
	'super',
	'prima',
	'mooi zo'
]);

/** "Thanks" after an answer: the conversation is over, nothing goes to the provider. */
export function isCloser(text: string): boolean {
	const w = words(text).filter((x) => !LULL_ALIASES.includes(x));
	return CLOSERS.has(w.join(' '));
}

// The whole utterance must be the answer. A "yes" inside other talk does not approve anything,
// and neither does a bare "okay" or "sure", which people say to each other all the time.
const YES = new Set([
	'yes',
	'yeah',
	'yep',
	'yes please',
	'yes do it',
	'yeah do it',
	'do it',
	'go ahead',
	'go for it',
	'allow it',
	'approve',
	'confirm',
	'start it',
	'send it',
	'ja',
	'ja graag',
	'ja hoor',
	'ja zeker',
	'ja doe maar',
	'ja doe het maar',
	'ja ga je gang',
	'ja dat mag',
	'ja is goed',
	'doe maar',
	'doe het maar',
	'ga je gang',
	'akkoord'
]);

const NO = new Set([
	'no',
	'nope',
	'nah',
	'no thanks',
	'no thank you',
	'dont',
	'dont do it',
	'do not',
	'deny',
	'not now',
	'nee',
	'ne',
	'nein',
	'nee hoor',
	'nee dank je',
	'nee bedankt',
	'nee niet doen',
	'nee laat maar',
	'nee liever niet',
	'niet doen',
	'liever niet'
]);

const answer = (text: string) =>
	words(text)
		.filter((x) => !LULL_ALIASES.includes(x))
		.join(' ');

export function isYes(text: string): boolean {
	return YES.has(answer(text));
}

export function isNo(text: string): boolean {
	return NO.has(answer(text));
}

const SEND = [
	"that's it",
	'thats it',
	'that is it',
	'send it',
	'send',
	'over',
	'dat was het',
	'dat is het',
	'verstuur',
	'verstuur maar'
];

/** An utterance that ends with "that's it": send the request now instead of waiting. */
export function endsWithSendPhrase(text: string): boolean {
	const n = normalize(text);
	return SEND.some((s) => {
		const p = normalize(s);
		return n === p || n.endsWith(' ' + p);
	});
}
