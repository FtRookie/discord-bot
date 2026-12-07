// catches operator mistakes and common parodies, not determined evasion; word-boundary based so clean words pass

import { UserError } from "@/util/Errors.ts";
import { Match, matches } from "@/util/StringMatch.ts";

// matched as a word prefix, so only words no common clean word begins with belong here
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
	"nigger",
	"nigga",
	"faggot",
	"fag",
	"kike",
	"wetback",
	"tranny",
	"coon",
	// parodies the leet and stretch folds can't reach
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

// standalone words only, as each sits inside clean words (assassin, document, spicy, cocktail, Fukushima),
// so suffixed forms are listed one by one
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

/** The flagged word plus a »marked« snippet for spotting false flags; undefined when clean. */
export function screen(text: string): { word: string; snippet: string } | undefined {
	const hit = firstHit(text, PREFIX_WORDS, PREFIX_FLAGS) ?? firstHit(text, WHOLE_WORDS, WHOLE_FLAGS);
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

type ScreenHit = NonNullable<ReturnType<typeof screen>>;

/** `where` names the field to edit, for commands with several text options. */
export function blockedWord(hit: ScreenHit, where: string): UserError {
	return new UserError(
		`Blocked word "${hit.word}" in ${where} — edit and resend. If it's a false flag:\n\`\`\`\n${hit.snippet}\n\`\`\``,
	);
}
