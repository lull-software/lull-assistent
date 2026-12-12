// Measures the voice that reads answers aloud: how soon the first words come, whether making the
// next sentence keeps ahead of playing the last one, what it costs, and whether Parakeet hears the
// words back. Usage:
//   node bench/voice.ts [--threads 2] [--runs 3] [--voice F1] [--speed 1] [--as-written] [--verbose]
// It reads the answers in bench/corpus-spoken.json the way the daemon does, with the installed
// supertonic-3 and parakeet-v3 models (lull-assistent setup, with Dutch on). It plays nothing.
// --as-written leaves numbers as the answer wrote them, to compare.
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import sherpa from 'sherpa-onnx-node';
import { VOICES, type VoiceId } from '../src/core/config.ts';
import { languageOf, plainSpeech, sentences, speakable } from '../src/core/spoken.ts';
import { SAMPLE_RATE, concat } from '../src/engine/audio.ts';
import { createSpeechEngine } from '../src/engine/speech.ts';
import { PAUSE_S, STEPS, loadVoice, trim } from '../src/engine/voice.ts';
import { wordErrors } from './stt/wer.mjs';

interface Item {
	id: string;
	lang: 'en' | 'nl';
	text: string;
}

const { values } = parseArgs({
	options: {
		threads: { type: 'string', default: '2' },
		runs: { type: 'string', default: '3' },
		voice: { type: 'string', default: 'F1' },
		speed: { type: 'string', default: '1' },
		'as-written': { type: 'boolean', default: false },
		verbose: { type: 'boolean', default: false }
	}
});
const threads = Number(values.threads);
const runs = Number(values.runs);
const speed = Number(values.speed);
if (!(speed > 0)) throw new Error(`--speed must be a number above 0, not ${values.speed}.`);
const sid = VOICES.indexOf(values.voice as VoiceId);
if (sid < 0) throw new Error(`No voice ${values.voice}. Try one of ${VOICES.join(', ')}.`);
const corpus = JSON.parse(
	fs.readFileSync(new URL('./corpus-spoken.json', import.meta.url), 'utf8')
) as Item[];

const NUMBER_WORDS: Record<string, number> = Object.fromEntries([
	...'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
		.split(' ')
		.map((w, i) => [w, i]),
	...'twenty thirty forty fifty sixty seventy eighty ninety'
		.split(' ')
		.map((w, i) => [w, 20 + 10 * i]),
	['hundred', 100],
	['thousand', 1e3],
	['million', 1e6],
	['billion', 1e9]
]);

/**
 * Numbers as digits without separators on both sides, so "384,400", "384.400" and "three
 * hundred eighty-four thousand four hundred" count as the same words. Parakeet writes numbers
 * either way, and the voice is not wrong when it does.
 */
function canonical(text: string, lang: 'en' | 'nl'): string {
	const [group, point] = lang === 'nl' ? ['.', ','] : [',', '.'];
	const t = text
		.toLowerCase()
		.replace(/([$€£])\s?(\d(?:[\d.,]*\d)?)/g, '$2 $1')
		.replace(/\$|\bdollar\b/g, ' dollars ')
		.replace(/€|\beuros\b/g, ' euro ')
		.replace(/£/g, ' pounds ')
		.replace(/\b(\d{1,2}):(\d{2})\b/g, '$1$2')
		.replace(new RegExp(`(\\d)\\${group}(?=\\d{3}\\b)`, 'g'), '$1')
		.replace(new RegExp(`(\\d)\\${point}(\\d)`, 'g'), '$1 point $2')
		.replace(/\bkomma\b/g, 'point')
		.replace(/([a-z])-([a-z])/g, '$1 $2');
	const out: string[] = [];
	let total = 0;
	let current = 0;
	let counting = false;
	const flush = () => {
		if (counting) out.push(String(total + current));
		total = current = 0;
		counting = false;
	};
	for (const token of t.split(/\s+/)) {
		const bare = token.replace(/[^a-z]/g, '');
		const value = token === bare ? NUMBER_WORDS[bare] : undefined;
		if (value === undefined) {
			if (!(bare === 'and' && token === bare && counting)) {
				flush();
				out.push(token);
			}
			continue;
		}
		counting = true;
		if (value === 100) current = (current || 1) * 100;
		else if (value >= 1000) {
			total += (current || 1) * value;
			current = 0;
		} else current += value;
	}
	flush();
	return out.join(' ');
}

const median = (xs: number[]) => {
	const s = [...xs].sort((a, b) => a - b);
	const mid = Math.floor(s.length / 2);
	return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const cpuMs = () => {
	const u = process.cpuUsage();
	return (u.user + u.system) / 1000;
};

const rss0 = process.memoryUsage().rss;
const t0 = performance.now();
const tts = await loadVoice(threads);
const loadMs = performance.now() - t0;
const voiceMb = (process.memoryUsage().rss - rss0) / 2 ** 20;
const ear = await createSpeechEngine({ engine: 'parakeet-v3', threads: 2 }, []);
const pause = new Float32Array(Math.round(PAUSE_S * tts.sampleRate));

const firstSound: number[] = [];
const rtf: number[] = [];
let speechS = 0;
let busyCpuMs = 0;
let late = 0;
let silent = 0;
let lateMs = 0;
const errors = { en: { errors: 0, words: 0 }, nl: { errors: 0, words: 0 } };

for (let run = 1; run <= runs; run++) {
	for (const item of corpus) {
		const text = plainSpeech(item.text);
		const fallback = languageOf(text);
		const audio: Float32Array[] = [];
		let ready = 0;
		let played = 0;
		for (const [i, sentence] of sentences(text).entries()) {
			const lang = languageOf(sentence, fallback);
			const cpu = cpuMs();
			const start = performance.now();
			const wave = await tts.generateAsync({
				text: values['as-written'] ? sentence : speakable(sentence, lang),
				sid,
				speed,
				generationConfig: { sid, speed, numSteps: STEPS, extra: { lang } }
			});
			const ms = performance.now() - start;
			busyCpuMs += cpuMs() - cpu;
			const samples = trim(wave.samples);
			if (!samples.length) silent++;
			const seconds = samples.length / tts.sampleRate + (i ? PAUSE_S : 0);
			speechS += seconds;
			if (seconds) rtf.push(ms / 1000 / seconds);
			ready += ms;
			if (i === 0) firstSound.push(ms);
			else if (ready > played) {
				late++;
				lateMs = Math.max(lateMs, ready - played);
				if (values.verbose)
					console.log(`${item.id}: sentence ${i + 1} late by ${(ready - played).toFixed(0)} ms`);
			}
			played = Math.max(played, ready) + seconds * 1000;
			audio.push(...(i ? [pause, samples] : [samples]));
		}
		const resampler = new sherpa.LinearResampler(tts.sampleRate, SAMPLE_RATE);
		const heard = await ear.transcribe(resampler.flush(concat(audio)));
		const counted = wordErrors(canonical(item.text, item.lang), canonical(heard, item.lang));
		errors[item.lang].errors += counted.errors;
		errors[item.lang].words += counted.words;
		if (values.verbose && run === 1) console.log(`${item.id}\t${counted.errors}\t${heard}`);
	}
}

const pct = (e: { errors: number; words: number }) =>
	`${((100 * e.errors) / e.words).toFixed(1)}% (${e.errors} of ${e.words} words)`;
console.log(
	[
		`threads ${threads}, ${STEPS} steps, voice ${values.voice}, speed ${speed}, ${runs} runs of ${corpus.length} answers`,
		`${(speechS / runs).toFixed(1)} s of speech per run, pauses included`,
		`load ${loadMs.toFixed(0)} ms, memory after load +${voiceMb.toFixed(0)} MB`,
		`first sound after ${median(firstSound).toFixed(0)} ms (median), ${Math.max(...firstSound).toFixed(0)} ms (slowest)`,
		`real-time factor ${median(rtf).toFixed(3)} (median), ${Math.max(...rtf).toFixed(3)} (slowest)`,
		`CPU ${(busyCpuMs / 1000 / speechS).toFixed(2)} s per second of speech`,
		`sentences that started late: ${late}, by ${lateMs.toFixed(0)} ms at most`,
		`sentences that came out without sound: ${silent}`,
		`heard back by Parakeet: English ${pct(errors.en)}, Dutch ${pct(errors.nl)} word errors`
	].join('\n')
);
