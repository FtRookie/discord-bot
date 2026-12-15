import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";
import { db } from "@/util/Database.ts";
import { UserError } from "@/util/Errors.ts";

// the game shows a player a short-lived code and publishes it on game.account_link; /verify redeems it
db.run(`
	CREATE TABLE IF NOT EXISTS roblox_links (
		robloxId INTEGER PRIMARY KEY,
		discordId TEXT NOT NULL,
		linkedAt INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS roblox_links_by_discord ON roblox_links (discordId);
`);

// account_links held one Roblox account per Discord account
if (db.query(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'account_links'`).get()) {
	db.transaction(() => {
		db.run(`INSERT OR IGNORE INTO roblox_links SELECT robloxId, discordId, linkedAt FROM account_links`);
		db.run(`DROP TABLE account_links`);
	})();
}

/** How many Roblox accounts one Discord account may link */
export const MAX_LINKS = 10;

const CODE_BACKFILL_MS = 15 * 60_000; // read back on restart; the game gives each code 10 minutes

export type PendingCode = { robloxId: number; expiresAt: number };
const pending = new Map<string, PendingCode>();

const CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export function normalizeCode(input: string): string | undefined {
	const compact = input.toUpperCase().replace(/[\s-]/g, "");
	if (!/^[A-Z0-9]{8}$/.test(compact)) return undefined;
	return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

function codeFromKafka(envelope: KafkaEnvelope): ({ code: string } & PendingCode) | undefined {
	const data = envelope.data as { userId?: unknown; code?: unknown; expiresAt?: unknown } | null;
	if (typeof data?.userId !== "number" || typeof data.code !== "string" || typeof data.expiresAt !== "number")
		return undefined;
	if (!CODE.test(data.code)) return undefined;
	return { code: data.code, robloxId: data.userId, expiresAt: data.expiresAt };
}

function prune(now: number) {
	for (const [code, entry] of pending) if (entry.expiresAt <= now) pending.delete(code);
}

export function startAccountLinks() {
	kafkaSubscribe(
		["game.account_link"],
		(envelope) => {
			const entry = codeFromKafka(envelope);
			if (!entry || entry.expiresAt <= Date.now()) return;
			pending.set(entry.code, { robloxId: entry.robloxId, expiresAt: entry.expiresAt });
		},
		CODE_BACKFILL_MS,
	);
	setInterval(() => prune(Date.now()), 60_000);
}

/** Removes the code, so no one else can redeem it meanwhile; `returnCode` puts it back when the link is refused */
export function takeCode(code: string): PendingCode | undefined {
	const entry = pending.get(code);
	if (!entry || entry.expiresAt <= Date.now()) return undefined;
	pending.delete(code);
	return entry;
}

export function returnCode(code: string, entry: PendingCode): void {
	pending.set(code, entry);
}

/** Throws a UserError when the Discord account already has MAX_LINKS others */
export function assertCanLink(discordId: string, robloxId: number): void {
	const others = linksByDiscord(discordId).filter((link) => link.robloxId !== robloxId);
	if (others.length >= MAX_LINKS) {
		throw new UserError(`That Discord account already has ${MAX_LINKS} Roblox accounts linked, the most allowed.`);
	}
}

/** A Roblox account linked to another Discord account moves here */
export function linkAccount(discordId: string, robloxId: number): void {
	assertCanLink(discordId, robloxId);
	db.query(
		`INSERT INTO roblox_links (robloxId, discordId, linkedAt) VALUES (?, ?, ?)
		ON CONFLICT(robloxId) DO UPDATE SET discordId = excluded.discordId, linkedAt = excluded.linkedAt`,
	).run(robloxId, discordId, Date.now());
}

export type AccountLink = { discordId: string; robloxId: number; linkedAt: number };

/** Oldest first */
export function linksByDiscord(discordId: string): AccountLink[] {
	return db.query(`SELECT * FROM roblox_links WHERE discordId = ? ORDER BY linkedAt`).all(discordId) as AccountLink[];
}

export function linkByRoblox(robloxId: number): AccountLink | undefined {
	return (db.query(`SELECT * FROM roblox_links WHERE robloxId = ?`).get(robloxId) as AccountLink | null) ?? undefined;
}
