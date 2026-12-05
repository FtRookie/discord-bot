// Screens player-facing command text (/announce, /kick reason, /ban public reason) before it is broadcast to
// the game. Catches operator mistakes and common meme/leetspeak parodies; NOT a defense against determined
// evasion. Word-boundary based throughout to avoid the "Scunthorpe problem" — clean words like assassin,
// class, spicy, arsenal, cocktail and Nigeria must never trip it.

import { UserError } from "./Errors.ts";
import { Match, matches } from "./StringMatch.ts";

// Matched at a LEADING word boundary, so suffixed forms ("shitty", "bitches") and stretched letters
// ("shiiit") are caught. Only words no common clean word begins with belong here.
const PREFIX_WORDS = [
	"fuck",
	"shit",
	"bitch",
	"cunt",
	"pussy",
	"slut",
	"whore",
	"wank",
	"twat",
	"bastard",
	"bollock",
	"douche",
	"piss",
	"bullshit",
	"dipshit",
	"jackass",
	"dumbass",
	"badass",
	"asshole",
	"motherfuck",
	"goddamn",
	"dickhead",
	// slurs, listed precisely so broadcast text can never carry them
	"nigger",
	"nigga",
	"faggot",
	"fag",
	"kike",
	"wetback",
	"tranny",
	"coon",
	// common meme / phonetic parodies the normalizer can't reach on its own
	"shid",
	"phuck",
	"phuk",
	"fuq",
	"fck",
	"fcuk",
	"biatch",
	"biotch",
	"beatch",
	"beotch",
	"azz",
];

// Too short or too embedded in clean words to prefix-match, so these require a STANDALONE word
// ("ass" in assassin/class, "cum" in document/cucumber, "spic" in spicy, "cock" in cocktail, "retard" in retardant,
// "fuk" in Fukushima, "niga" in Niigata), so their suffixed forms are listed one by one.
const WHOLE_WORDS = [
	"ass",
	"cum",
	"cock",
	"dick",
	"arse",
	"prick",
	"spic",
	"chink",
	"dyke",
	"damn",
	"crap",
	"hell",
	"retard",
	"retards",
	"retarded",
	"fuk",
	"fuking",
	"fukin",
	"niga",
	"nigas",
];

// clean words and phrases a listed word still reaches, through stretched letters or a standalone match
const CLEAN = ["shiitake", "cum laude"];
const cleanPattern = new RegExp(CLEAN.join("|"), "gi");

// Leet + Stretch fold evasion; Prefix catches suffixed forms, Wildcard requires a standalone word.
const PREFIX_FLAGS = Match.Normalized | Match.Leet | Match.Stretch | Match.Prefix;
const WHOLE_FLAGS = Match.Normalized | Match.Leet | Match.Stretch | Match.Wildcard;

function firstHit(text: string, words: string[], flags: number): { start: number; end: number } | undefined {
	let best: { start: number; end: number } | undefined;
	for (const word of words) {
		const { hits, indices, lengths } = matches(text, word, flags);
		const start = indices[0];
		if (hits > 0 && start !== undefined && (!best || start < best.start)) {
			best = { start, end: start + (lengths[0] ?? 0) };
		}
	}
	return best;
}

/** Flagged span of the ORIGINAL text plus a »marked« snippet to eyeball false flags; undefined when clean. */
export function screen(text: string): { word: string; snippet: string } | undefined {
	// blanked with spaces of the same length, so the hit's indices still point into the original text
	const masked = text.replace(cleanPattern, (clean) => " ".repeat(clean.length));
	const hit = firstHit(masked, PREFIX_WORDS, PREFIX_FLAGS) ?? firstHit(masked, WHOLE_WORDS, WHOLE_FLAGS);
	if (!hit) return undefined;

	const { start, end } = hit;
	const from = Math.max(0, start - 24);
	const to = Math.min(text.length, end + 24);
	const snippet =
		`${from > 0 ? "…" : ""}${text.slice(from, start)}»${text.slice(start, end)}«${text.slice(end, to)}${to < text.length ? "…" : ""}`
			.replace(/[`\r\n]+/g, " ")
			.trim();
	return { word: text.slice(start, end), snippet };
}

export type ScreenHit = NonNullable<ReturnType<typeof screen>>;

/** `where` names the field to edit, for commands with several text options. */
export function blockedWord(hit: ScreenHit, where: string): UserError {
	return new UserError(
		`Blocked word "${hit.word}" in ${where} — edit and resend. If it's a false flag:\n\`\`\`\n${hit.snippet}\n\`\`\``,
	);
}
