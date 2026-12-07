import { Config } from "@/Config.ts";
import { db, getState, replaceAll, setState } from "@/util/Database.ts";
import { RateWindow } from "@/util/RateLimit.ts";
import { countMatches, MatchPreset } from "@/util/StringMatch.ts";

type PhraseTrigger = "phrase" | "mention";

/** `phrase` fires when ≥ `count` of `terms` match under `flags` (see Match); `mention` on a direct ping. */
export type PhraseRule = {
	kind?: PhraseTrigger; // absent means "phrase"
	flags: number;
	terms: string[];
	count: number;
	response: string;
	rate?: number; // per minute; past it, a timeout replaces the reply
	cooldownMs?: number; // paces only: the rule goes quiet for that user, no punishment
	timeout?: boolean; // absent means true
	timeoutResponse?: string; // absent: timeout is silent
	timeoutReason?: string; // shown in Discord's audit log
};

type Row = {
	kind: PhraseTrigger;
	flags: number;
	terms: string;
	count: number;
	response: string;
	rate: number | null;
	cooldown_ms: number | null;
	timeout: number | null;
	timeout_response: string | null;
	timeout_reason: string | null;
};

const COLUMNS = [
	"kind",
	"flags",
	"terms",
	"count",
	"response",
	"rate",
	"cooldown_ms",
	"timeout",
	"timeout_response",
	"timeout_reason",
];

// derived from COLUMNS so the read cannot miss a column the write has
const SELECT = COLUMNS.map((column) => (column === "count" ? `"${column}"` : column)).join(", ");

const isSet = (value: unknown) => value !== null && value !== undefined;

// spread so an unset column is absent, not null: consumers test `=== undefined`
export const rowToRule = (row: Row): PhraseRule => ({
	kind: row.kind,
	flags: row.flags,
	terms: JSON.parse(row.terms) as string[],
	count: row.count,
	response: row.response,
	...(isSet(row.rate) ? { rate: row.rate } : {}),
	...(isSet(row.cooldown_ms) ? { cooldownMs: row.cooldown_ms } : {}),
	...(isSet(row.timeout) ? { timeout: row.timeout !== 0 } : {}), // SQLite has no boolean
	...(isSet(row.timeout_response) ? { timeoutResponse: row.timeout_response } : {}),
	...(isSet(row.timeout_reason) ? { timeoutReason: row.timeout_reason } : {}),
});

export const PhraseResponses: PhraseRule[] = (
	db.query(`SELECT ${SELECT} FROM phrase_responses ORDER BY id`).all() as Row[]
).map(rowToRule);

const save = () =>
	replaceAll(
		"phrase_responses",
		COLUMNS,
		PhraseResponses.map((rule) => ({
			kind: rule.kind ?? "phrase",
			flags: rule.flags,
			terms: JSON.stringify(rule.terms),
			count: rule.count,
			response: rule.response,
			rate: rule.rate,
			cooldown_ms: rule.cooldownMs,
			timeout: rule.timeout === undefined ? undefined : Number(rule.timeout),
			timeout_response: rule.timeoutResponse,
			timeout_reason: rule.timeoutReason,
		})),
	);

export function addPhraseResponse(rule: PhraseRule) {
	PhraseResponses.push(rule);
	save();
}

/** `index` is 1-based, as /phrase-response list shows it. */
export function removePhraseResponse(index: number): PhraseRule | undefined {
	if (index < 1 || index > PhraseResponses.length) return undefined;
	const [removed] = PhraseResponses.splice(index - 1, 1);
	save();
	return removed;
}

export function matchPhrase(message: string): PhraseRule | undefined {
	return PhraseResponses.find(
		(rule) => rule.kind !== "mention" && countMatches(message, rule.terms, rule.flags) >= rule.count,
	);
}

export function mentionRule(): PhraseRule | undefined {
	return PhraseResponses.find((rule) => rule.kind === "mention");
}

const timeoutHits = new WeakMap<PhraseRule, RateWindow>(); // a removed rule's windows are collected with it

/** Records the trip, then reports whether it's past the per-minute rate. */
export function shouldTimeout(rule: PhraseRule, userId: string): boolean {
	if (rule.rate === undefined) return false;
	const window = timeoutHits.get(rule) ?? new RateWindow(60_000);
	timeoutHits.set(rule, window);
	return window.hit(userId).count > rule.rate;
}

const cooldowns = new WeakMap<PhraseRule, RateWindow>();

function cooldownWindow(rule: PhraseRule): RateWindow | undefined {
	if (rule.cooldownMs === undefined) return undefined;
	const existing = cooldowns.get(rule);
	if (existing) return existing;
	const created = new RateWindow(rule.cooldownMs);
	cooldowns.set(rule, created);
	return created;
}

/** Query only; starts no cooldown. */
export const onCooldown = (rule: PhraseRule, userId: string): boolean =>
	(cooldownWindow(rule)?.peek(userId).count ?? 0) > 0;

/** Call only after a reply, so asking mid-cooldown doesn't delay the next answer. */
export const startCooldown = (rule: PhraseRule, userId: string): void => void cooldownWindow(rule)?.hit(userId);

const GAME_LINK = "Game [here](https://www.roblox.com/games/86822363308738/Underengineered)";
const SEEDED = "seeded-builtin-rules";

/** Inserts the built-in rules once; appended, so a rule added later can shadow them. */
export function seedBuiltinRules(): void {
	if (getState(SEEDED) !== undefined) return; // a deleted one stays deleted across restarts

	addPhraseResponse({
		kind: "phrase",
		flags: MatchPreset.wildcard,
		terms: ["game", "where"],
		count: 2,
		response: GAME_LINK,
		cooldownMs: 60 * 60 * 1000, // asking twice in an hour is the same person, not a second person asking
	});
	addPhraseResponse({
		kind: "mention",
		flags: 0,
		terms: [],
		count: 0,
		response: GAME_LINK,
		rate: Config.mention.rate,
		timeoutResponse: "Shut up, bye",
		timeoutReason: "Spamming bot pings",
	});

	setState(SEEDED, new Date().toISOString());
	console.log("[phrase] seeded the built-in game-link rules");
}
