import { db } from "@/util/Database.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS soft_ban_log (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		userId INTEGER NOT NULL,
		at INTEGER NOT NULL,
		moderator TEXT NOT NULL,
		banned INTEGER NOT NULL,
		expiresAt INTEGER,
		privateReason TEXT,
		displayReason TEXT
	);
	CREATE INDEX IF NOT EXISTS soft_ban_log_user ON soft_ban_log (userId, at);
`);

/** A soft ban or its lifting; `at` and `expiresAt` in Unix ms */
export type SoftBanEntry = {
	readonly userId: number;
	readonly at: number;
	readonly moderator: string;
	readonly banned: boolean;
	readonly expiresAt?: number;
	readonly privateReason?: string;
	readonly displayReason?: string;
};

type Row = {
	userId: number;
	at: number;
	moderator: string;
	banned: number;
	expiresAt: number | null;
	privateReason: string | null;
	displayReason: string | null;
};

/** Soft bans live only in the player's public database row, so their history is kept here */
export function recordSoftBan(entry: SoftBanEntry): void {
	db.query(
		`INSERT INTO soft_ban_log (userId, at, moderator, banned, expiresAt, privateReason, displayReason)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
	).run(
		entry.userId,
		entry.at,
		entry.moderator,
		entry.banned ? 1 : 0,
		entry.expiresAt ?? null,
		entry.privateReason ?? null,
		entry.displayReason ?? null,
	);
}

/** Newest first, for one user or everyone */
export function softBanLog(userId: number | undefined, limit: number): SoftBanEntry[] {
	const rows = (
		userId === undefined
			? db.query(`SELECT * FROM soft_ban_log ORDER BY at DESC LIMIT ?`).all(limit)
			: db.query(`SELECT * FROM soft_ban_log WHERE userId = ? ORDER BY at DESC LIMIT ?`).all(userId, limit)
	) as Row[];
	return rows.map((r) => ({
		userId: r.userId,
		at: r.at,
		moderator: r.moderator,
		banned: r.banned === 1,
		...(r.expiresAt !== null ? { expiresAt: r.expiresAt } : {}),
		...(r.privateReason !== null ? { privateReason: r.privateReason } : {}),
		...(r.displayReason !== null ? { displayReason: r.displayReason } : {}),
	}));
}
