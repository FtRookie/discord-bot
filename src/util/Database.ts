import { Database } from "bun:sqlite";
import { join } from "node:path";

const file = join(import.meta.dirname, "..", "..", "data.db"); // repo root, gitignored

// bun test sets NODE_ENV; tests run on the deploy box beside the live bot, so they must never open its file
export const db = new Database(process.env.NODE_ENV === "test" ? ":memory:" : file, { create: true });

// never name a column after a SQLite keyword: `"trigger"` silently degrades to a string literal
// default journal mode on purpose: one process writes, and WAL would leave -wal and -shm files beside it
db.run(`
	CREATE TABLE IF NOT EXISTS reactions (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		"match" TEXT NOT NULL UNIQUE,
		emoji TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS replies (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		"match" TEXT NOT NULL UNIQUE,
		text TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS phrase_responses (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		kind TEXT NOT NULL DEFAULT 'phrase',
		flags INTEGER NOT NULL,
		terms TEXT NOT NULL,
		"count" INTEGER NOT NULL,
		response TEXT NOT NULL,
		rate INTEGER,
		cooldown_ms INTEGER,
		timeout INTEGER,
		timeout_response TEXT,
		timeout_reason TEXT
	);
	CREATE TABLE IF NOT EXISTS reminders (
		id TEXT PRIMARY KEY,
		userId TEXT NOT NULL,
		channelId TEXT NOT NULL,
		message TEXT NOT NULL,
		fireAt INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS honeypot_bans (
		userId TEXT PRIMARY KEY,
		guildId TEXT NOT NULL,
		unbanAt INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS voice_rooms (
		channelId TEXT PRIMARY KEY,
		ownerId TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS state (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	);
`);

/** Replaces a table's contents with `rows`, in order, so row order tracks the caller's in-memory array. */
export function replaceAll(table: string, columns: string[], rows: Record<string, unknown>[]): void {
	const names = columns.map((c) => `"${c}"`).join(", ");
	const holes = columns.map(() => "?").join(", ");
	const insert = db.query(`INSERT INTO ${table} (${names}) VALUES (${holes})`);
	db.transaction(() => {
		db.run(`DELETE FROM ${table}`);
		for (const row of rows) insert.run(...columns.map((c) => (row[c] ?? null) as string | number | null));
	})();
}

export function getState(key: string): string | undefined {
	const row = db.query(`SELECT value FROM state WHERE key = ?`).get(key) as { value: string } | null;
	return row?.value;
}

export function setState(key: string, value: string): void {
	db.query(`INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(
		key,
		value,
	);
}

export function clearState(key: string): void {
	db.query(`DELETE FROM state WHERE key = ?`).run(key);
}

export const PENDING_RESTART = "pending-restart";
