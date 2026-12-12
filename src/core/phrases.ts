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
	'okay',
	'ok',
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
/** Spellings that are also common words, so only the local model may treat them as the name. */
const LULL_WEAK = [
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

export interface WakeWords {
	/** Exact spellings that count as the wake word on their own. */
	strong: Set<string>;
	/** Spellings that only make the local model look closer. */
	weak: Set<string>;
	/** The shape of a misheard name right after a greeting ("hey Lowe"). Only makes the model look. */
	fuzzy: RegExp | null;
}

export function wakeWords(configured: string[]): WakeWords {
	const strong = new Set<string>();
	const weak = new Set<string>();
	let fuzzy: RegExp | null = null;
	for (const raw of configured) {
		const w = normalize(raw);
		if (!w) continue;
		strong.add(w);
		if (w === 'lull') {
			LULL_ALIASES.forEach((a) => strong.add(a));
			LULL_WEAK.forEach((a) => weak.add(a));
			fuzzy = /^l[aeiouy][a-z]{0,2}$/;
		}
	}
	for (const s of strong) weak.delete(s);
	return { strong, weak, fuzzy };
}

export interface WakeHit {
	/** The words after the wake word. */
	rest: string[];
}

/** A wake word as the first word, or right after a greeting ("hey Lull, ..."). */
export function findWake(text: string, wake: WakeWords): WakeHit | null {
	const w = words(text);
	for (let i = 0; i < Math.min(w.length, 3); i++) {
		const word = w[i]!;
		if (wake.strong.has(word)) return { rest: w.slice(i + 1) };
		if (!GREETINGS.has(word)) return null;
	}
	return null;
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
	/^ik heb (?:een |net een )?(?:goed |nieuw )?idee\b/,
	/^(?:snel |nieuw )?idee\b/,
	/^noteer\b/,
	/^schrijf (?:dit |dat )?op\b/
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
	'write',
	'schrijf',
	'assistant',
	'assistent'
]);

/** A hint word anywhere, or something that sounds like the wake word near the start. */
export function hasHint(text: string, wake: WakeWords): boolean {
	const w = words(text);
	if (w.some((x) => HINTS.has(x))) return true;
	const head = w.slice(0, 3);
	if (head.some((x) => wake.strong.has(x) || wake.weak.has(x))) return true;
	// "Hey Lowe, what is ...": a short l-word right after a greeting may be the name, misheard.
	const { fuzzy } = wake;
	return !!fuzzy && head.some((x, i) => i > 0 && GREETINGS.has(head[i - 1]!) && fuzzy.test(x));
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
	'stop maar',
	'annuleer'
];

/** A short utterance that only says "never mind". */
export function isCancel(text: string): boolean {
	const w = words(text).filter((x) => !GREETINGS.has(x));
	const n = w.join(' ');
	return w.length <= 4 && CANCEL.some((c) => n === c || n.startsWith(c + ' '));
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
	'dank je',
	'dank je wel',
	'dankjewel',
	'bedankt',
	'top',
	'prima'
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
	'doe maar',
	'ga je gang'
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
	'nee dank je',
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
	'verstuur'
];

/** An utterance that ends with "that's it": send the request now instead of waiting. */
export function endsWithSendPhrase(text: string): boolean {
	const n = normalize(text);
	return SEND.some((s) => {
		const p = normalize(s);
		return n === p || n.endsWith(' ' + p);
	});
}
