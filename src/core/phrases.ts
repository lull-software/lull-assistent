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

/** Words that may come before the wake word: "hey Sail", "okay Sail", "hé Sail". */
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
	'hoy',
	'ay',
	'eh',
	'hay',
	'a'
]);

/**
 * What speech models write for "Sail": sale, sell, cell, syle, sales, sailed (docs/benchmarks.md).
 * Most are everyday words, "sail" included, so one counts as the name only after a greeting or
 * in front of a request.
 */
const SAIL = /^(?:s|c(?=[eiy])|z(?=[ae]i|ee))[aeiouy]{1,4}l(?:l|e|le)?(?:s|ed)?$/;

/** Greetings nobody puts before the everyday words. "So, sale prices ..." and "he sailed" are talk. */
const CALLS = new Set([
	'hey',
	'hay',
	'hi',
	'hoi',
	'hoy',
	'hello',
	'hallo',
	'okay',
	'ok',
	'oke',
	'zeg'
]);

/** Words a request starts with. "Is" is not one: "sale is until Friday". */
const REQUESTS = new Set(
	(
		'what whats how hows who whos where wheres when why which can could would will do does did should ' +
		'tell give show find search look check read open close start stop play pause resume skip next ' +
		'turn set put make add create write translate summarize summarise explain remind remember note ' +
		'call send mail email text book list help calculate convert mute unmute launch go run please lets ' +
		'i im id ive ' +
		'wat hoe hoeveel wie waar wanneer waarom welke welk kan kun kunt zou wil doe vertel geef toon ' +
		'zoek kijk lees open sluit start stop speel pauzeer zet maak voeg schrijf vertaal leg herinner ' +
		'onthoud noteer bel stuur laat help reken stel ik'
	).split(' ')
);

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
	/** Names, as words joined by spaces. They count at the start of a sentence. */
	names: Set<string>;
	/** Names of five letters or more, without spaces. A spelling close to one makes the model look. */
	near: string[];
	/** "Sail" is one of the names. */
	sail: boolean;
	longest: number;
}

export function wakeWords(configured: string[]): WakeWords {
	const names = new Set<string>();
	const near: string[] = [];
	let sail = false;
	for (const raw of configured) {
		const w = nameWords(raw);
		while (w.length > 1 && GREETINGS.has(w[0]!)) w.shift();
		const name = w.join(' ');
		if (name === 'sail') sail = true;
		else if (name) {
			names.add(name);
			if (w.join('').length >= 5) near.push(w.join(''));
		}
	}
	const longest = Math.max(1, ...[...names].map((s) => s.split(' ').length));
	return { names, near, sail, longest };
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
		out.push(key === 'sail' ? 'Sail' : typed.join(' '));
	}
	return out;
}

export function displayName(configured: string[]): string {
	return spokenNames(configured)[0] ?? 'Sail';
}

export interface WakeHit {
	/** The words after the wake word. */
	rest: string[];
}

export function findWake(text: string, wake: WakeWords): WakeHit | null {
	const w = unglue(nameWords(text), wake);
	for (let i = 0; i < Math.min(w.length, 3); i++) {
		for (let n = wake.longest; n >= 1; n--) {
			if (wake.names.has(w.slice(i, i + n).join(' '))) return { rest: w.slice(i + n) };
		}
		const rest = w.slice(i + 1);
		if (wake.sail && meansSail(w[i]!, w[i - 1], rest)) return { rest };
		if (!GREETINGS.has(w[i]!)) return null;
	}
	return null;
}

function meansSail(word: string, before: string | undefined, rest: string[]): boolean {
	if (!SAIL.test(word)) return false;
	if (REQUESTS.has(rest[0]!) || findIdeaOpener(rest)) return true;
	const sure = word === 'sail' || word === 'sale';
	// "Okay, sell it" is talk, and "hey cell" with nothing after it is a call.
	return before ? CALLS.has(before) && (sure || !rest.length) : sure && !rest.length;
}

/** "HeySale, what is ...": speech models write a greeting and the name as one word. */
function unglue(w: string[], wake: WakeWords): string[] {
	const name = /^(?:hey|hay|hee|hoi|hooi|hoy|hi|hallo|hello|okay)([a-z]{3,})$/.exec(
		w[0] ?? ''
	)?.[1];
	const glued = name && (wake.names.has(name) || (wake.sail && SAIL.test(name)));
	return glued ? ['hey', name, ...w.slice(1)] : w;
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
	// Speech models write "note to self" as "not to self" or "up to self".
	/^[a-z]+ to self\b/,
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
	if (words(text).some((x) => HINTS.has(x))) return true;
	const n = nameWords(text);
	for (let i = 0; i < Math.min(n.length, 3); i++) {
		for (let k = 1; k <= wake.longest + 1 && i + k <= n.length; k++) {
			const run = n.slice(i, i + k);
			if (wake.names.has(run.join(' '))) return true;
			if (wake.near.some((name) => nearName(run.join(''), name))) return true;
		}
	}
	return false;
}

const isName = (run: string, wake: WakeWords) =>
	wake.names.has(run) || (wake.sail && SAIL.test(run));

/** The words of an utterance without the assistant's name, so "Sail, stop" reads as "stop". */
function withoutName(text: string, wake: WakeWords): string[] {
	const w = nameWords(text);
	const out: string[] = [];
	for (let i = 0; i < w.length;) {
		let n = wake.longest;
		while (n > 0 && !isName(w.slice(i, i + n).join(' '), wake)) n--;
		if (!n) out.push(w[i]!);
		i += n || 1;
	}
	return out;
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
export function isCancel(text: string, wake: WakeWords): boolean {
	const w = withoutName(text, wake).filter((x) => !GREETINGS.has(x));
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
 * "Stop" while Sail reads an answer aloud. The microphone hears Sail too, so the whole utterance
 * must say stop, or end with the name and stop ("... Sail, stop"): an answer that merely
 * contains the word must not cut itself off.
 */
export function isHush(text: string, wake: WakeWords): boolean {
	const plain = withoutName(text, wake).filter((x) => !GREETINGS.has(x));
	if (HUSH.has(plain.join(' '))) return true;
	const w = nameWords(text);
	const name = w.findLastIndex((x) => isName(x, wake));
	return name >= 0 && HUSH.has(w.slice(name + 1).join(' '));
}

/** Sounds a listener makes without asking anything. "Yes" and "no" are left out: they may answer. */
const BACKCHANNEL = new Set([
	'uh huh',
	'aha',
	'yeah',
	'yep',
	'ok',
	'okay',
	'right',
	'sure',
	'i see',
	'got it',
	'ja',
	'jaja',
	'oke',
	'okee',
	'nou',
	'goed'
]);

/** A hum, however the speech model spells it: "Mhm" comes back as "M Hm." too. */
const HUM = /^(?:[mh]+|h?u+h*|u+m+|a+h+|o+h+|e+r*m*)$/;

export function isBackchannel(text: string, wake: WakeWords): boolean {
	let rest = withoutName(text, wake)
		.filter((w) => !HUM.test(w))
		.join(' ');
	for (let more = true; more && rest;) {
		more = false;
		for (const b of BACKCHANNEL) {
			if (rest === b || rest.startsWith(b + ' ')) {
				rest = rest.slice(b.length).trim();
				more = true;
				break;
			}
		}
	}
	return !rest;
}

export function isEcho(text: string, said: string): boolean {
	const heard = words(text);
	const own = new Set(words(said));
	return heard.filter((w) => own.has(w)).length >= 0.7 * heard.length;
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
export function isCloser(text: string, wake: WakeWords): boolean {
	return CLOSERS.has(withoutName(text, wake).join(' '));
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

export function isYes(text: string, wake: WakeWords): boolean {
	return YES.has(withoutName(text, wake).join(' '));
}

export function isNo(text: string, wake: WakeWords): boolean {
	return NO.has(withoutName(text, wake).join(' '));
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
