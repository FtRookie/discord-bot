import { db } from "./Database.ts";
import { type KafkaEnvelope, KafkaSubscribe } from "./Kafka.ts";

/**
 * Discord ↔ Roblox account links. The game shows a player a short-lived code and publishes it on game.account_link;
 * /verify redeems it. Each Discord account links to one Roblox account and the other way round.
 */
db.run(`
	CREATE TABLE IF NOT EXISTS account_links (
		discordId TEXT PRIMARY KEY,
		robloxId INTEGER NOT NULL UNIQUE,
		linkedAt INTEGER NOT NULL
	);
`);

/** How far back a restart reads codes; the game gives each one 10 minutes */
const CODE_BACKFILL_MS = 15 * 60_000;

type PendingCode = { robloxId: number; expiresAt: number };
const pending = new Map<string, PendingCode>();

const CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

/** A code as typed: any case, spaces ignored, the dash optional. Undefined when it cannot be one */
export function NormalizeCode(input: string): string | undefined {
	const compact = input.toUpperCase().replace(/[\s-]/g, "");
	if (!/^[A-Z0-9]{8}$/.test(compact)) return undefined;
	return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

/** The code a game.account_link message carries, or undefined when its data is not one */
export function CodeFromKafka(envelope: KafkaEnvelope): ({ code: string } & PendingCode) | undefined {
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

export function StartAccountLinks() {
	KafkaSubscribe(
		["game.account_link"],
		(envelope) => {
			const entry = CodeFromKafka(envelope);
			if (!entry || entry.expiresAt <= Date.now()) return;
			pending.set(entry.code, { robloxId: entry.robloxId, expiresAt: entry.expiresAt });
		},
		CODE_BACKFILL_MS,
	);
	setInterval(() => prune(Date.now()), 60_000);
}

/** Uses up `code` and links `discordId` to its player. Undefined when the code is unknown or expired */
export function RedeemCode(code: string, discordId: string): number | undefined {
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

/** The Roblox account linked to a Discord account */
export function LinkedRobloxId(discordId: string): number | undefined {
	const row = db.query(`SELECT robloxId FROM account_links WHERE discordId = ?`).get(discordId) as {
		robloxId: number;
	} | null;
	return row?.robloxId;
}
