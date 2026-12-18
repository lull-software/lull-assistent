import { words } from './phrases.ts';
import type { Turn } from './types.ts';

// The voice reads every word it gets, so Markdown, links and code become plain sentences first.

export type Lang = 'en' | 'nl';

const MAX_CHARS = 700;

const REST: Record<Lang, string> = {
	en: 'The rest is on screen.',
	nl: 'De rest staat op het scherm.'
};

/** Played when the user tries a voice in Settings. Neither sentence holds the name. */
export const VOICE_SAMPLE: Record<Lang, string> = {
	en: 'Hi, this is how I sound when I read an answer to you.',
	nl: 'En zo klink ik als ik in het Nederlands antwoord.'
};

// Common words of one language that the other does not use. Words both share, such as
// "is", "in" and "was", count for neither.
const DUTCH = new Set(
	(
		'de het een en ik je jij jouw niet dat die dit er op te met voor zijn wat maar ook nog wel ' +
		'om naar bij uit hoe waar wordt kan kun zal heb hebt heeft waren geen mijn ze zij jullie ' +
		'u als dan omdat want graag morgen vandaag uur minuten graden goed nu dus even hier daar ' +
		'ja nee zo veel meer moet wil kunt gaat komt van'
	).split(' ')
);
const ENGLISH = new Set(
	(
		'the a an and i you your not that this there to with for are what but also still about ' +
		'how where will can have has were no my they them if then because please tomorrow today ' +
		'hours minutes degrees good now so just here yes much more must want go comes of it be at'
	).split(' ')
);

export function languageOf(text: string, fallback: Lang = 'en'): Lang {
	let nl = 0;
	let en = 0;
	for (const w of words(text)) {
		if (DUTCH.has(w)) nl++;
		else if (ENGLISH.has(w)) en++;
	}
	return nl > en ? 'nl' : en > nl ? 'en' : fallback;
}

export function plainSpeech(markdown: string): string {
	return (
		markdown
			.replace(/```[\s\S]*?(?:```|$)/g, ' ')
			.replace(/^\s*\|.*\|\s*$/gm, ' ')
			.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
			.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
			.replace(/https?:\/\/\S+/g, ' ')
			// Supertonic acts out tags such as <laugh>.
			.replace(/<[^<>\n]{1,40}>/g, ' ')
			.replace(/`([^`\n]*)`/g, '$1')
			.replace(/^\s*#{1,6}\s+(.*?)[.:!?]?\s*$/gm, '$1.')
			.replace(/^\s*(?:[-*+]|\d+[.)])\s+(.*?)\s*$/gm, (_, item: string) =>
				/[.!?:;]$/.test(item) ? item : `${item}.`
			)
			.replace(/\*\*|__|~~/g, '')
			.replace(/(^|\s)[*_]+(?=\S)/g, '$1')
			.replace(/(?<=\S)[*_]+(?=\s|$|[.,!?;:])/g, '')
			.replace(/\p{Extended_Pictographic}/gu, ' ')
			.replace(/\s+/g, ' ')
			.trim()
	);
}

const SCALE: [number, Record<Lang, string>][] = [
	[1e9, { en: 'billion', nl: 'miljard' }],
	[1e6, { en: 'million', nl: 'miljoen' }],
	[1e3, { en: 'thousand', nl: 'duizend' }]
];
const POINT: Record<Lang, string> = { en: 'point', nl: 'komma' };
const MONEY: Record<string, Record<Lang, string>> = {
	$: { en: 'dollars', nl: 'dollar' },
	'€': { en: 'euros', nl: 'euro' },
	'£': { en: 'pounds', nl: 'pond' }
};

const ONES = (
	'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen ' +
	'fifteen sixteen seventeen eighteen nineteen'
).split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');

const spaced = (digits: string) => digits.split('').join(' ');

/** 1 to 999. In English the voice reads "384" as "three eighty-four" now and then. */
function english(n: number): string {
	const words: string[] = [];
	if (n >= 100) words.push(`${ONES[Math.floor(n / 100)]} hundred`);
	const rest = n % 100;
	if (rest >= 20)
		words.push(TENS[Math.floor(rest / 10) - 2] + (rest % 10 ? `-${ONES[rest % 10]}` : ''));
	else if (rest) words.push(ONES[rest]!);
	return words.join(' ');
}

function grouped(n: number, lang: Lang): string {
	const say = (k: number) => (lang === 'en' ? english(k) : String(k));
	const parts: string[] = [];
	for (const [size, word] of SCALE) {
		if (n < size) continue;
		parts.push(`${say(Math.floor(n / size))} ${word[lang]}`);
		n %= size;
	}
	if (n) parts.push(say(n));
	return parts.join(' ');
}

/**
 * Numbers written the way the voice reads them right. It garbles separators and most numbers
 * from 1000 up ("1250" comes out as "150"), but reads years, small numbers and words well.
 */
export function speakable(sentence: string, lang: Lang): string {
	const [group, point] = lang === 'nl' ? ['.', ','] : [',', '.'];
	const number = new RegExp(
		`\\d{1,3}(?:\\${group}\\d{3})+(?:\\${point}\\d+)?|\\d+(?:\\${point}\\d+)?`,
		'g'
	);
	return sentence
		.replace(
			/([$€£])\s?(\d(?:[\d.,]*\d)?)(\s(?:thousand|million|billion|duizend|miljoen|miljard))?/g,
			(_, sign: string, n: string, scale = '') => `${n}${scale} ${MONEY[sign]![lang]}`
		)
		.replace(number, (n) => {
			const [whole, fraction] = n.split(point) as [string, string | undefined];
			const digits = whole.replaceAll(group, '');
			const plain = whole === digits;
			const read =
				plain && (digits.length > 6 || /^0\d/.test(digits))
					? spaced(digits)
					: Number(digits) >= (lang === 'en' ? 100 : 1000) &&
						  !(plain && /^(19|20)\d\d$/.test(digits))
						? grouped(Number(digits), lang)
						: digits;
			if (!fraction || /^0+$/.test(fraction)) return read;
			return `${read} ${POINT[lang]} ${fraction.length > 2 ? spaced(fraction) : fraction}`;
		});
}

/** Sentences, split where a stop is followed by a space, so "12.5" stays whole. */
export function sentences(text: string): string[] {
	return text
		.split(/(?<=[.!?…])\s+/)
		.map((s) => s.trim())
		.filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Markdown at the end of a streaming answer that reads differently once it is closed. */
const UNCLOSED =
	/\[[^\]\n]*(?:\](?:\([^)\n]*)?)?$|(?<!`)`[^`\n]*$|<[^<>\n]{0,40}$|(?:^|\n)[ \t]*\|[^\n]*$/;

/**
 * The sentences of an answer that Sail reads aloud, cut after about 700 characters. While the
 * answer still streams in, its last sentence and an unclosed link, code, tag or table row wait.
 */
export function readable(reply: string, done: boolean): string[] {
	const open = done ? null : UNCLOSED.exec(reply);
	const all = sentences(plainSpeech(open ? reply.slice(0, open.index) : reply));
	const kept: string[] = [];
	let length = 0;
	for (const s of done ? all : all.slice(0, -1)) {
		if (kept.length && length + s.length > MAX_CHARS) {
			kept.push(REST[languageOf(kept.join(' '))]);
			break;
		}
		kept.push(s);
		length += s.length + 1;
	}
	return kept;
}

/** An idea is not read back: the chime and the notification say it was saved. */
export function spokenAnswer(turn: Turn): string {
	return turn.route === 'idea' ? '' : readable(turn.reply, true).join(' ');
}

const DONE_MARK = /^\s*[✓✔✅]\uFE0F?\s*/u;

/** A reply to an order carried out, without its mark, or null for any other reply. */
export function quietReply(reply: string): string | null {
	const mark = DONE_MARK.exec(reply);
	return mark ? reply.slice(mark[0].length) : null;
}
