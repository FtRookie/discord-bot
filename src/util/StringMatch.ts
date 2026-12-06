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

/** Non-overlapping hits; `indices` and `lengths` are parallel. */
export type MatchResult = { hits: number; indices: number[]; lengths: number[] };

// Folded when Match.Leet is set. Strictly 1-for-1, so it's length-preserving and match indices still address
// the original text.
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

// Stretch, whitespace and punctuation tolerance all live in the pattern rather than in a rewritten message,
// so the reported indices stay true to the original text.
function regexBody(term: string, flags: number, wordScope: boolean): string {
	const atoms = Array.from(term, (c) => (/\s/.test(c) ? "\\s+" : escapeRe(c) + (flags & Match.Stretch ? "+" : "")));
	const glue = (flags & Match.Normalized) !== 0 && !wordScope ? "\\p{P}*" : "";
	return atoms.join(glue);
}

/** Indices are into the ORIGINAL message: only length-preserving folds (Leet, case via regex flag) touch it. */
export function matches(message: string, term: string, flags: number): MatchResult {
	const wordScope = (flags & (Match.Wildcard | Match.Prefix)) !== 0;
	const searched = flags & Match.Leet ? foldLeet(message) : message;
	const t = (flags & Match.Leet ? foldLeet(term) : term).trim();
	if (!t) return { hits: 0, indices: [], lengths: [] };

	const edge = "(?<![\\p{L}\\p{N}])"; // unicode-aware word edge; ASCII-only \b mishandles accents
	const ends = (flags & Match.Normalized) !== 0 ? "[\\s\\p{P}]*" : "\\s*";
	const b = regexBody(t, flags, wordScope);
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

export function countMatches(message: string, terms: string[], flags: number): number {
	return terms.reduce((n, term) => n + (matches(message, term, flags).hits > 0 ? 1 : 0), 0);
}
