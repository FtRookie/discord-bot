import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";
import { db } from "@/util/Database.ts";

// the game shows a player a short-lived code and publishes it on game.account_link; /verify redeems it
db.run(`
	CREATE TABLE IF NOT EXISTS account_links (
		discordId TEXT PRIMARY KEY,
		robloxId INTEGER NOT NULL UNIQUE,
		linkedAt INTEGER NOT NULL
	);
`);

const CODE_BACKFILL_MS = 15 * 60_000; // read back on restart; the game gives each code 10 minutes

type PendingCode = { robloxId: number; expiresAt: number };
const pending = new Map<string, PendingCode>();

const CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export function normalizeCode(input: string): string | undefined {
	const compact = input.toUpperCase().replace(/[\s-]/g, "");
	if (!/^[A-Z0-9]{8}$/.test(compact)) return undefined;
	return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

export function codeFromKafka(envelope: KafkaEnvelope): ({ code: string } & PendingCode) | undefined {
	const data = envelope.data as { userId?: unknown; code?: unknown; expiresAt?: unknown } | null;
	if (typeof data?.userId !== "number" || typeof data.code !== "string" || typeof data.expiresAt !== "number") {
		return undefined;
	}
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

export function redeemCode(code: string, discordId: string): number | undefined {
	const entry = pending.get(code);
	if (!entry) return undefined;
	pending.delete(code);
	if (entry.expiresAt <= Date.now()) return undefined;

	db.transaction(() => {
		db.query(`DELETE FROM account_links WHERE robloxId = ? OR discordId = ?`).run(entry.robloxId, discordId);
		db.query(`INSERT INTO account_links (discordId, robloxId, linkedAt) VALUES (?, ?, ?)`).run(
			discordId,
			entry.robloxId,
			Date.now(),
		);
	})();
	return entry.robloxId;
}

export type AccountLink = { discordId: string; robloxId: number; linkedAt: number };

export function linkByDiscord(discordId: string): AccountLink | undefined {
	return (
		(db.query(`SELECT * FROM account_links WHERE discordId = ?`).get(discordId) as AccountLink | null) ?? undefined
	);
}

export function linkByRoblox(robloxId: number): AccountLink | undefined {
	return (
		(db.query(`SELECT * FROM account_links WHERE robloxId = ?`).get(robloxId) as AccountLink | null) ?? undefined
	);
}
