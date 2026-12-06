import { Config } from "../Config.ts";
import { db, getState, replaceAll, setState } from "../util/Database.ts";
import { RateWindow } from "../util/RateLimit.ts";
import { countMatches, MatchPreset } from "../util/StringMatch.ts";

/** How a rule is triggered. A mention is not text, so no Match flags can express it. */
export type PhraseTrigger = "phrase" | "mention";

/** `phrase` fires when ≥ `count` of `terms` match under `flags` (see Match); `mention` on a direct ping. */
export type PhraseRule = {
	kind?: PhraseTrigger; // absent means "phrase", so every rule written before mentions existed still works
	flags: number;
	terms: string[];
	count: number;
	response: string;
	rate?: number; // per minute; past it, timed out for Config.phrase.timeoutMs instead of the reply
	cooldownMs?: number; // only paces: rule goes quiet for that user, no punishment
	timeout?: boolean; // absent means true, so a rule written before this existed still punishes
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

// Derived from COLUMNS rather than written out, so a column added to the write list cannot be missing from
// the read. Forgetting one is silent: the field arrives undefined and every guard below reads it as "set".
const SELECT = COLUMNS.map((column) => (column === "count" ? `"${column}"` : column)).join(", ");

const isSet = (value: unknown) => value !== null && value !== undefined;

// spread rather than assigned throughout: the consumers test `=== undefined`, which a null would slip past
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

// index is 1-based, as shown by /phrase-response list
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

// deletable like any other rule, so may be gone
export function mentionRule(): PhraseRule | undefined {
	return PhraseResponses.find((rule) => rule.kind === "mention");
}

// One window per rule, keyed by the rule object so a removed rule's bookkeeping is collected along with it.
const timeoutHits = new WeakMap<PhraseRule, RateWindow>();

// records the trip, then reports whether it's past the per-minute rate
export function shouldTimeout(rule: PhraseRule, userId: string): boolean {
	if (rule.rate === undefined) return false;
	const window = timeoutHits.get(rule) ?? new RateWindow(60_000);
	timeoutHits.set(rule, window);
	return window.hit(userId).count > rule.rate;
}

// Also per rule, and separate from the timeout windows: a rule can pace itself without punishing anyone.
const cooldowns = new WeakMap<PhraseRule, RateWindow>();

function cooldownWindow(rule: PhraseRule): RateWindow | undefined {
	if (rule.cooldownMs === undefined) return undefined;
	const existing = cooldowns.get(rule);
	if (existing) return existing;
	const created = new RateWindow(rule.cooldownMs);
	cooldowns.set(rule, created);
	return created;
}

// query only, starts nothing
export const onCooldown = (rule: PhraseRule, userId: string): boolean =>
	(cooldownWindow(rule)?.peek(userId).count ?? 0) > 0;

// only after an actual reply: clock runs from the last answer, so asking mid-cooldown doesn't delay the next
export const startCooldown = (rule: PhraseRule, userId: string): void => void cooldownWindow(rule)?.hit(userId);

const GAME_LINK = "Game [here](https://www.roblox.com/games/86822363308738/Underengineered)";
const SEEDED = "seeded-builtin-rules";

// inserted once, then owned by the table; appended, so a rule added later can shadow them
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
