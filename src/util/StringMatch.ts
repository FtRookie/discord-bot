/** Composable match flags: a spec is normalization + a shape, OR'd together. */
export const Match = {
	Normalized: 1 << 0, // lowercase, no punctuation, any spaces
	Substring: 1 << 1, // term appears anywhere, including mid-word
	Wildcard: 1 << 2, // term is a standalone word, any position and order
	Prefix: 1 << 3, // term begins a word ("shit" → "shitty")
	Leet: 1 << 4, // fold leet swaps before matching ("sh!t" → "shit")
	Stretch: 1 << 5, // let the term's letters repeat ("shiiit" → "shit")
} as const;

/** Flag combos the /phrase-response mode dropdown maps to. */
export const MatchPreset = {
	exact: 0,
	whole: Match.Normalized,
	soft: Match.Normalized | Match.Substring,
	wildcard: Match.Normalized | Match.Wildcard,
	prefix: Match.Normalized | Match.Prefix,
} as const;

type MatchResult = { hits: number; indices: number[]; lengths: number[] };

// strictly 1-for-1, so match indices still address the original text
const LEET: Record<string, string> = {
	"@": "a",
	"4": "a",
	"3": "e",
	"1": "i",
	"!": "i",
	"|": "i",
	"0": "o",
	$: "s",
	"5": "s",
	"7": "t",
};
const foldLeet = (text: string) => Array.from(text, (c) => LEET[c] ?? c).join("");
const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// tolerance lives in the pattern, not in a rewritten message, so indices stay true to the original text
function regexBody(term: string, flags: number, wordScope: boolean): string {
	const atoms = Array.from(term, (c) => (/\s/.test(c) ? "\\s+" : escapeRe(c) + (flags & Match.Stretch ? "+" : "")));
	const glue = (flags & Match.Normalized) !== 0 && !wordScope ? "\\p{P}*" : "";
	return atoms.join(glue);
}

/** Non-overlapping hits; indices address the original message. A term `a|b` matches either alternative */
export function matches(message: string, term: string, flags: number): MatchResult {
	const wordScope = (flags & (Match.Wildcard | Match.Prefix)) !== 0;
	const searched = flags & Match.Leet ? foldLeet(message) : message;
	// split before folding, which reads "|" as a leet "i"
	const alternatives = term
		.split("|")
		.map((alt) => (flags & Match.Leet ? foldLeet(alt) : alt).trim())
		.filter(Boolean);
	if (alternatives.length === 0) return { hits: 0, indices: [], lengths: [] };

	const edge = "(?<![\\p{L}\\p{N}])"; // unicode-aware word edge; ASCII-only \b mishandles accents
	const ends = (flags & Match.Normalized) !== 0 ? "[\\s\\p{P}]*" : "\\s*";
	const b = `(?:${alternatives.map((alt) => regexBody(alt, flags, wordScope)).join("|")})`;
	const source =
		flags & Match.Wildcard
			? `${edge}${b}(?![\\p{L}\\p{N}])`
			: flags & Match.Prefix
				? `${edge}${b}`
				: flags & Match.Substring
					? b
					: `^${ends}${b}${ends}$`;

	const re = new RegExp(source, (flags & Match.Normalized) !== 0 ? "gui" : "gu");
	const found = [...searched.matchAll(re)];
	return {
		hits: found.length,
		indices: found.map((m) => m.index ?? 0),
		lengths: found.map((m) => (m[0] ?? "").length),
	};
}

/** Space-separated words, where `(to verify)` keeps a phrase as one word or alternative; undefined if a bracket is unclosed */
export function splitWordTerms(input: string): string[] | undefined {
	const terms: string[] = [];
	let term = "";
	let depth = 0;
	for (const c of input) {
		if (c === "(") depth++;
		else if (c === ")") {
			if (--depth < 0) return undefined;
		} else if (/\s/.test(c) && depth === 0) {
			if (term) terms.push(term);
			term = "";
		} else term += c;
	}
	if (depth !== 0) return undefined;
	if (term) terms.push(term);
	return terms.map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
}

export function countMatches(message: string, terms: string[], flags: number): number {
	return terms.reduce((n, term) => n + (matches(message, term, flags).hits > 0 ? 1 : 0), 0);
}
