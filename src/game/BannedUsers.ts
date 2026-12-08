import { Config } from "@/Config.ts";
import { listRestrictions } from "@/game/OpenCloud.ts";
import { lookupUsers } from "@/game/RobloxUsers.ts";
import { db, getState, setState } from "@/util/Database.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS banned_users (
		userId INTEGER PRIMARY KEY,
		active INTEGER NOT NULL,
		bannedAt INTEGER,
		name TEXT,
		displayName TEXT
	);
`);

const SYNCED = "banned-users-synced";

export type BannedUser = { userId: number; bannedAt?: number; name?: string; displayName?: string };

let syncing: Promise<void> | undefined;

/** Re-reads the game's ban list from Open Cloud when the stored copy is older than Config.detect.banSyncMs */
export function syncBans(): Promise<void> {
	if (Date.now() - Number(getState(SYNCED) ?? 0) < Config.detect.banSyncMs) return Promise.resolve();
	syncing ??= pull().finally(() => {
		syncing = undefined;
	});
	return syncing;
}

/** When the stored copy was last read, if ever */
export function bansSyncedAt(): number | undefined {
	const at = Number(getState(SYNCED));
	return at > 0 ? at : undefined;
}

type Row = { userId: number; active: number; bannedAt: number | null; name: string | null; displayName: string | null };

async function pull(): Promise<void> {
	const rows = new Map<number, Row>();
	let token: string | undefined;
	for (let page = 0; page < Config.detect.maxBanPages; page++) {
		const { userRestrictions = [], nextPageToken } = await listRestrictions(token);
		for (const r of userRestrictions) {
			const userId = Number((r.user ?? r.path)?.split("/").at(-1));
			if (!Number.isInteger(userId) || userId <= 0) continue;
			const start = Date.parse(r.gameJoinRestriction?.startTime ?? "");
			rows.set(userId, {
				userId,
				active: r.gameJoinRestriction?.active ? 1 : 0,
				bannedAt: Number.isNaN(start) ? null : start,
				name: null,
				displayName: null,
			});
		}
		token = nextPageToken;
		if (!token) break;
	}

	const known = new Map(
		(db.query(`SELECT userId, name, displayName FROM banned_users WHERE name IS NOT NULL`).all() as Row[]).map(
			(r) => [r.userId, r],
		),
	);
	const unnamed = [...rows.keys()].filter((id) => !known.has(id));
	const fetched = await lookupUsers(unnamed);
	for (const row of rows.values()) {
		const name = known.get(row.userId) ?? fetched.get(row.userId);
		row.name = name?.name ?? null;
		row.displayName = name?.displayName ?? null;
	}

	const insert = db.query(
		`INSERT INTO banned_users (userId, active, bannedAt, name, displayName) VALUES (?, ?, ?, ?, ?)`,
	);
	db.transaction(() => {
		db.run(`DELETE FROM banned_users`);
		for (const r of rows.values()) insert.run(r.userId, r.active, r.bannedAt, r.name, r.displayName);
	})();
	setState(SYNCED, String(Date.now()));
}

/** Everyone banned right now, as of the last sync */
export function activeBans(): BannedUser[] {
	const rows = db.query(`SELECT * FROM banned_users WHERE active = 1`).all() as Row[];
	return rows.map((r) => ({
		userId: r.userId,
		bannedAt: r.bannedAt ?? undefined,
		name: r.name ?? undefined,
		displayName: r.displayName ?? undefined,
	}));
}
