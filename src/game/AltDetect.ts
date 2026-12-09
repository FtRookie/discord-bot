import { Config } from "@/Config.ts";
import { when } from "@/discord/Log.ts";
import { linkByRoblox } from "@/game/AccountLinks.ts";
import type { BannedUser } from "@/game/BannedUsers.ts";
import { firstSeen, historyStart, type Session, sessionsOf } from "@/game/PlayerSessions.ts";
import { accountCreated, type RobloxUser } from "@/game/RobloxUsers.ts";

const WEIGHT = {
	linked: 100,
	name: 30,
	afterBan: 15,
	handoff: 10,
	maxHandoff: 40,
	together: -20,
	young: 15,
	veryYoung: 25,
};
const DAY = 24 * 60 * 60 * 1000;
const AGE_CHECKS = 25; // single-user Roblox calls, so only the top suspects get one

export type Clue = { weight: number; text: string };
export type Suspect = { user: RobloxUser; banned: RobloxUser; score: number; clues: Clue[] };

type Name = { raw: string; norm: string; bigrams: Map<string, number> };
type Profile = {
	user: RobloxUser;
	names: Name[];
	sessions: Session[];
	firstSeen?: number;
	discordId?: string;
	bannedAt?: number;
};

function nameOf(raw: string): Name | undefined {
	const norm = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
	if (norm.length < 4) return undefined;
	const bigrams = new Map<string, number>();
	for (let i = 0; i < norm.length - 1; i++) {
		const gram = norm.slice(i, i + 2);
		bigrams.set(gram, (bigrams.get(gram) ?? 0) + 1);
	}
	return { raw, norm, bigrams };
}

function sharedBigrams(x: Name, y: Name): number {
	let shared = 0;
	for (const [gram, count] of x.bigrams) shared += Math.min(count, y.bigrams.get(gram) ?? 0);
	return shared;
}

function editDistance(a: string, b: string): number {
	let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const row = [i];
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			row[j] = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
		}
		prev = row;
	}
	return prev[b.length] ?? 0;
}

function longestCommonRun(a: string, b: string): number {
	let best = 0;
	let prev = new Array<number>(b.length + 1).fill(0);
	for (let i = 1; i <= a.length; i++) {
		const row = new Array<number>(b.length + 1).fill(0);
		for (let j = 1; j <= b.length; j++) {
			if (a[i - 1] !== b[j - 1]) continue;
			row[j] = (prev[j - 1] ?? 0) + 1;
			best = Math.max(best, row[j] ?? 0);
		}
		prev = row;
	}
	return best;
}

// an edit breaks at most two bigrams and a shared run of n letters shares n - 1, so most pairs skip both tables
function alike(x: Name, y: Name): boolean {
	const long = Math.max(x.norm.length, y.norm.length);
	const short = Math.min(x.norm.length, y.norm.length);
	const edits = Math.floor(long * 0.25);
	const shared = sharedBigrams(x, y);
	if (long - short <= edits && shared >= long - 1 - 2 * edits && editDistance(x.norm, y.norm) <= edits) return true;
	const run = Math.max(5, Math.ceil(short * 0.7));
	return shared >= run - 1 && longestCommonRun(x.norm, y.norm) >= run;
}

/** Names that read as one person's: at most a quarter of the letters changed, or most of the shorter one shared */
export function namesAlike(a: string, b: string): boolean {
	const x = nameOf(a);
	const y = nameOf(b);
	return x !== undefined && y !== undefined && alike(x, y);
}

function firstStartFrom(sessions: Session[], at: number): Session | undefined {
	let lo = 0;
	let hi = sessions.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if ((sessions[mid]?.start ?? 0) < at) lo = mid + 1;
		else hi = mid;
	}
	return sessions[lo];
}

/** Times one account left and the other joined within `gapMs`, either way round; open sessions have no leave yet */
export function handoffs(a: Session[], b: Session[], gapMs: number): number {
	const switches = (from: Session[], to: Session[]) =>
		from.filter((f) => {
			const next = f.open ? undefined : firstStartFrom(to, f.end);
			return next !== undefined && next.start - f.end <= gapMs;
		}).length;
	return switches(a, b) + switches(b, a);
}

export function overlapMs(a: Session[], b: Session[]): number {
	let total = 0;
	for (const x of a) for (const y of b) total += Math.max(0, Math.min(x.end, y.end) - Math.max(x.start, y.start));
	return total;
}

const span = (ms: number) =>
	ms < 2 * DAY ? `${Math.max(1, Math.round(ms / 3_600_000))}h` : `${Math.round(ms / DAY)}d`;

/** What ties `account` to the banned one; `historyFrom` is where join history begins, so "first seen" means something */
export function compare(account: Profile, banned: Profile, historyFrom?: number): Clue[] {
	const clues: Clue[] = [];
	if (account.discordId && account.discordId === banned.discordId)
		clues.push({ weight: WEIGHT.linked, text: `both are /verify-linked to <@${account.discordId}>` });

	const close = account.names.find((mine) => banned.names.some((theirs) => alike(mine, theirs)));
	if (close) clues.push({ weight: WEIGHT.name, text: `name "${close.raw}" is close to **${banned.user.name}**'s` });

	const seen = account.firstSeen;
	const bannedAt = banned.bannedAt;
	const historyCovers = historyFrom === undefined || (seen !== undefined && seen > historyFrom + DAY);
	if (seen !== undefined && bannedAt !== undefined && historyCovers) {
		const after = seen - bannedAt;
		if (after >= 0 && after <= Config.detect.afterBanMs)
			clues.push({ weight: WEIGHT.afterBan, text: `first seen in game ${span(after)} after the ban` });
	}

	// with thousands of players, accounts on at the same hours cross within minutes by chance
	const switched = clues.length > 0 ? handoffs(account.sessions, banned.sessions, Config.detect.handoffMs) : 0;
	if (switched > 0)
		clues.push({
			weight: Math.min(switched * WEIGHT.handoff, WEIGHT.maxHandoff),
			text: `one left and the other joined within ${Config.detect.handoffMs / 60_000} min, ${switched}×`,
		});

	const together = clues.length > 0 ? overlapMs(account.sessions, banned.sessions) : 0;
	if (together >= 5 * 60_000)
		clues.push({ weight: WEIGHT.together, text: `but were in game at the same time for ${span(together)}` });
	return clues;
}

/** The parts of an account `compare` reads; exported for tests */
export function profile(user: RobloxUser, rest: Omit<Profile, "user" | "names">): Profile {
	return { user, names: [...new Set([user.name, user.displayName])].flatMap((raw) => nameOf(raw) ?? []), ...rest };
}

const score = (clues: Clue[]) => clues.reduce((sum, c) => sum + c.weight, 0);

const stored = (user: RobloxUser, bannedAt?: number) =>
	profile(user, {
		sessions: sessionsOf(user.id, 0),
		firstSeen: firstSeen(user.id),
		discordId: linkByRoblox(user.id)?.discordId,
		bannedAt,
	});

/** Every pairing of an account with a banned one that has any clue, highest score first */
export async function detectAlts(accounts: RobloxUser[], banned: BannedUser[]): Promise<Suspect[]> {
	const history = historyStart();
	const bannedProfiles = banned.map((b) =>
		stored({ id: b.userId, name: b.name ?? String(b.userId), displayName: b.displayName ?? "" }, b.bannedAt),
	);
	const suspects: Suspect[] = [];
	for (const [i, user] of accounts.entries()) {
		if (i % 50 === 49) await new Promise((resolve) => setImmediate(resolve)); // lets Discord and Kafka in mid-scan
		if (Config.detect.trusted.includes(user.id)) continue;
		const mine = stored(user);
		for (const theirs of bannedProfiles) {
			if (theirs.user.id === user.id) continue;
			const clues = compare(mine, theirs, history);
			if (score(clues) > 0) suspects.push({ user, banned: theirs.user, score: score(clues), clues });
		}
	}
	suspects.sort((a, b) => b.score - a.score);

	const aged = [...new Set(suspects.map((s) => s.user.id))].slice(0, AGE_CHECKS);
	const created = new Map(await Promise.all(aged.map(async (id) => [id, await accountCreated(id)] as const)));
	for (const s of suspects) {
		const at = created.get(s.user.id);
		if (at === undefined) continue;
		const days = (Date.now() - at) / DAY;
		if (days > Config.detect.youngAccountDays) continue;
		s.clues.push({ weight: days <= 7 ? WEIGHT.veryYoung : WEIGHT.young, text: `account made ${when(at, "R")}` });
		s.score = score(s.clues);
	}
	return suspects.sort((a, b) => b.score - a.score);
}
