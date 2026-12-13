import { Config } from "@/Config.ts";
import { type KafkaEnvelope, kafkaRead, kafkaSubscribe } from "@/game/Kafka.ts";
import { db } from "@/util/Database.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS join_leave (
		eventId TEXT PRIMARY KEY,
		userId INTEGER NOT NULL,
		at INTEGER NOT NULL,
		joined INTEGER NOT NULL,
		jobId TEXT,
		minutes REAL
	);
	CREATE INDEX IF NOT EXISTS join_leave_user ON join_leave (userId, at);
`);

const TOPIC = "game.join_leave";
const OPEN_SESSION_MS = 12 * 60 * 60 * 1000; // a join with no leave yet counts as still on for at most this long

type JoinLeave = { at: number; joined: boolean; jobId?: string; minutes?: number };
/** A stretch on one server; `open` when no leave was recorded and it runs to now */
export type Session = { start: number; end: number; jobId?: string; open: boolean };

const insert = db.query(
	`INSERT OR IGNORE INTO join_leave (eventId, userId, at, joined, jobId, minutes) VALUES (?, ?, ?, ?, ?, ?)`,
);

function record(envelope: KafkaEnvelope): void {
	const data = envelope.data as { userId?: unknown; joined?: unknown; session?: { minutes?: unknown } } | null;
	if (typeof data?.userId !== "number" || typeof data.joined !== "boolean") return;
	const minutes = typeof data.session?.minutes === "number" ? data.session.minutes : null;
	insert.run(
		envelope.eventId,
		data.userId,
		envelope.at,
		data.joined ? 1 : 0,
		envelope.server?.jobId ?? null,
		minutes,
	);
}

async function catchUp(): Promise<void> {
	const newest = (db.query(`SELECT MAX(at) AS at FROM join_leave`).get() as { at: number | null }).at;
	let since = newest === null ? Date.now() - Config.kafka.retentionMs : newest - Config.kafka.catchUpMarginMs;
	for (;;) {
		const page = await kafkaRead(TOPIC, since);
		db.transaction(() => {
			for (const envelope of page) record(envelope);
		})();
		const last = page.at(-1)?.at;
		// a page is in arrival order, so the next starts a margin before its last `at` to catch late batches
		const next = last === undefined ? since : last - Config.kafka.catchUpMarginMs;
		if (page.length < Config.kafka.readPage || next <= since) return;
		since = next;
	}
}

// jobId → when its last server_stats arrived; a join is only live on a server still reporting, as a crash sends no leave
const reporting = new Map<string, number>();

function heard(envelope: KafkaEnvelope): void {
	const jobId = envelope.server?.jobId;
	if (!jobId) return;
	reporting.set(jobId, Math.max(reporting.get(jobId) ?? 0, envelope.at));
	for (const [id, at] of reporting) if (Date.now() - at > Config.alerts.forgetMs) reporting.delete(id);
}

export function startPlayerSessions(): void {
	kafkaSubscribe(
		[TOPIC, "game.server_stats"],
		(envelope) => (envelope.topic === TOPIC ? record(envelope) : heard(envelope)),
		Config.alerts.forgetMs,
	);
	catchUp().catch((err) => console.error("[sessions] catch-up from Kafka failed:", err));
}

/** The server a player is on now and since when: an open session on a server still reporting stats */
export function onlineNow(userId: number, now = Date.now()): { jobId: string; since: number } | undefined {
	const live = sessionsOf(userId, now - OPEN_SESSION_MS, now).findLast((s) => s.open && s.jobId);
	const lastHeard = live?.jobId ? reporting.get(live.jobId) : undefined;
	if (!live?.jobId || lastHeard === undefined || now - lastHeard > Config.alerts.forgetMs) return undefined;
	return { jobId: live.jobId, since: live.start };
}

/** Minutes in game since `from`, a session still open counting to now */
export function minutesPlayed(userId: number, from: number, now = Date.now()): number {
	const ms = sessionsOf(userId, from, now).reduce(
		(sum, s) => sum + Math.min(s.end, now) - Math.max(s.start, from),
		0,
	);
	return ms / 60_000;
}

/** The player's latest join or leave on record */
export function lastSeen(userId: number): number | undefined {
	const row = db.query(`SELECT MAX(at) AS at FROM join_leave WHERE userId = ?`).get(userId) as { at: number | null };
	return row.at ?? undefined;
}

/** The oldest event on record, for saying how far back history goes */
export function historyStart(): number | undefined {
	return (db.query(`SELECT MIN(at) AS at FROM join_leave`).get() as { at: number | null }).at ?? undefined;
}

/** The player's oldest join or leave on record */
export function firstSeen(userId: number): number | undefined {
	return (
		(db.query(`SELECT MIN(at) AS at FROM join_leave WHERE userId = ?`).get(userId) as { at: number | null }).at ??
		undefined
	);
}

/** Everyone with a join or leave since `from` */
export function playersSince(from: number): number[] {
	const rows = db.query(`SELECT DISTINCT userId FROM join_leave WHERE at >= ?`).all(from) as { userId: number }[];
	return rows.map((r) => r.userId);
}

export function sessionsOf(userId: number, from: number, now = Date.now()): Session[] {
	const rows = db
		.query(`SELECT at, joined, jobId, minutes FROM join_leave WHERE userId = ? AND at >= ? ORDER BY at`)
		.all(userId, from - OPEN_SESSION_MS) as {
		at: number;
		joined: number;
		jobId: string | null;
		minutes: number | null;
	}[];
	const events = rows.map(
		(r): JoinLeave => ({
			at: r.at,
			joined: r.joined === 1,
			jobId: r.jobId ?? undefined,
			minutes: r.minutes ?? undefined,
		}),
	);
	return pairSessions(events, now).filter((s) => s.end > from);
}

/** Joins matched to leaves; a leave with no join starts `minutes` before it, a join with no leave runs to now */
export function pairSessions(events: JoinLeave[], now: number): Session[] {
	const sessions: Session[] = [];
	const open = new Map<string, number>();
	for (const e of events) {
		const server = e.jobId ?? "";
		if (e.joined) {
			open.set(server, e.at);
			continue;
		}
		const joinedAt = open.get(server);
		open.delete(server);
		const start = joinedAt ?? (e.minutes !== undefined ? e.at - e.minutes * 60_000 : undefined);
		if (start !== undefined && start <= e.at) sessions.push({ start, end: e.at, jobId: e.jobId, open: false });
	}
	// joins left open: a later join elsewhere ended them unrecorded, and only the newest can still be live
	const newest = Math.max(...open.values());
	for (const [server, start] of open) {
		if (start !== newest || now - start > OPEN_SESSION_MS) continue;
		sessions.push({ start, end: now, jobId: server || undefined, open: true });
	}
	return sessions.sort((a, b) => a.start - b.start);
}

/** Minutes online in each hour of the day (0–23), at `offsetHours` from UTC */
export function minutesByHour(sessions: Session[], offsetHours: number): number[] {
	const hours = new Array<number>(24).fill(0);
	const HOUR = 60 * 60_000;
	const shift = offsetHours * HOUR;
	for (const s of sessions) {
		let at = s.start + shift;
		const end = s.end + shift;
		while (at < end) {
			const boundary = (Math.floor(at / HOUR) + 1) * HOUR;
			const until = Math.min(boundary, end);
			const hour = ((Math.floor(at / HOUR) % 24) + 24) % 24;
			hours[hour] = (hours[hour] ?? 0) + (until - at) / 60_000;
			at = until;
		}
	}
	return hours;
}
