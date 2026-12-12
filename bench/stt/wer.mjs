// Text normalization and word error rate for the STT benchmark.
const UNITS = {
	zero: 0,
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	eleven: 11,
	twelve: 12,
	thirteen: 13,
	fourteen: 14,
	fifteen: 15,
	sixteen: 16,
	seventeen: 17,
	eighteen: 18,
	nineteen: 19
};
const TENS = {
	twenty: 20,
	thirty: 30,
	forty: 40,
	fifty: 50,
	sixty: 60,
	seventy: 70,
	eighty: 80,
	ninety: 90
};
function wordsToDigits(words) {
	const out = [];
	let i = 0;
	while (i < words.length) {
		const w = words[i];
		if (w in TENS) {
			let n = TENS[w];
			if (words[i + 1] in UNITS && UNITS[words[i + 1]] < 10) {
				n += UNITS[words[i + 1]];
				i++;
			}
			out.push(String(n));
			i++;
			continue;
		}
		if (w in UNITS && w !== 'one') {
			out.push(String(UNITS[w]));
			i++;
			continue;
		}
		out.push(w);
		i++;
	}
	return out;
}
export function normalize(text) {
	let t = text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
	t = t
		.replace(/%/g, ' percent')
		.replace(/\bok\b/g, 'okay')
		.replace(/-/g, ' ');
	t = t.replace(/[^a-z0-9' ]+/g, ' ').replace(/'/g, '');
	return wordsToDigits(t.split(/\s+/).filter(Boolean));
}
export function editDistance(a, b) {
	const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
	for (let j = 1; j <= b.length; j++) d[0][j] = j;
	for (let i = 1; i <= a.length; i++)
		for (let j = 1; j <= b.length; j++)
			d[i][j] = Math.min(
				d[i - 1][j] + 1,
				d[i][j - 1] + 1,
				d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
			);
	return d[a.length][b.length];
}
export function wordErrors(ref, hyp) {
	const r = normalize(ref),
		h = normalize(hyp);
	return { errors: editDistance(r, h), words: r.length };
}
