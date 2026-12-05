import { Config } from "../Config.ts";
import { type KafkaEnvelope, KafkaSubscribe } from "./Kafka.ts";
import { LogColor, LogEvent } from "./Log.ts";
import { RateWindow } from "./RateLimit.ts";
import { LookupNames } from "./Roblox.ts";

// Game events read from Kafka and posted to the /log channel: a speaker playing distorted or
// bass-boosted audio, and a server whose performance has fallen past the thresholds in Config.alerts.

export type LoudAlert = {
	userId: number;
	soundId: string;
	assetId?: string;
	volume?: number;
	peak: number;
	mean: number;
	jobId?: string;
};

/** A `game.block_content.loud` message worth posting, or undefined for a malformed or turned-down one */
export function LoudFromKafka(envelope: KafkaEnvelope): LoudAlert | undefined {
	const data = envelope.data as {
		userId?: unknown;
		soundId?: unknown;
		volume?: unknown;
		peak?: unknown;
		mean?: unknown;
	} | null;
	if (typeof data?.userId !== "number" || typeof data.soundId !== "string") return undefined;
	const volume = typeof data.volume === "number" ? data.volume : undefined;
	if (volume !== undefined && volume < Config.alerts.loudMinVolume) return undefined;
	return {
		userId: data.userId,
		soundId: data.soundId,
		assetId: data.soundId.match(/\d+/)?.[0],
		volume,
		peak: typeof data.peak === "number" ? data.peak : 0,
		mean: typeof data.mean === "number" ? data.mean : 0,
		jobId: envelope.server?.jobId,
	};
}

export type ServerStats = {
	jobId: string;
	players?: number;
	region?: string;
	uptimeMinutes?: number;
	memoryMb?: number;
	physicsFpsMean?: number;
	fpsLow1Percent?: number;
	highLoad?: boolean;
	databaseUp?: boolean; // this server's own view: false after a database request failed, until one succeeds
};

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export function StatsFromKafka(envelope: KafkaEnvelope): ServerStats | undefined {
	const jobId = envelope.server?.jobId;
	const data = envelope.data as Record<string, unknown> | null;
	if (!jobId || typeof data !== "object" || data === null) return undefined;
	return {
		jobId,
		players: num(data.players),
		region: typeof data.region === "string" ? data.region : undefined,
		uptimeMinutes: num(data.uptimeMinutes),
		memoryMb: num(data.memoryMb),
		physicsFpsMean: num(data.physicsFpsMean),
		fpsLow1Percent: num(data.fpsLow1Percent),
		highLoad: data.highLoad === true,
		databaseUp: typeof data.databaseUp === "boolean" ? data.databaseUp : undefined,
	};
}

/** What is wrong with a server, one line each; empty when it is healthy or too young to judge */
export function Problems(stats: ServerStats): string[] {
	if ((stats.uptimeMinutes ?? 0) < Config.alerts.minUptimeMinutes) return [];
	const problems: string[] = [];
	// the game's own flag: a full window of physics averaging under 45 fps
	if (stats.highLoad) problems.push(`High load: physics averaging **${(stats.physicsFpsMean ?? 0).toFixed(1)}** fps`);
	if (stats.fpsLow1Percent !== undefined && stats.fpsLow1Percent < Config.alerts.fpsLow1Percent)
		problems.push(`Stutter: slowest 1% of frames at **${stats.fpsLow1Percent.toFixed(1)}** fps`);
	if (stats.memoryMb !== undefined && stats.memoryMb >= Config.alerts.memoryMb)
		problems.push(`Memory: **${Math.round(stats.memoryMb)} MB**`);
	return problems;
}

export type Transition = "start" | "escalate" | "remind" | "recover" | undefined;

type Tracked = { troubled: boolean; since: number; escalated: boolean; postedAt: number; seenAt: number };

/**
 * One server's alert state across its stats, so a server in trouble is posted when it enters, escalated (with a
 * ping) once it has stayed in trouble for `escalateMs`, posted again every `remindMs` after that, and once when
 * it recovers, rather than on every minute's report.
 */
export class PerformanceTracker {
	private readonly servers = new Map<string, Tracked>();

	update(jobId: string, troubled: boolean, now: number): Transition {
		this.forget(now);
		const tracked = this.servers.get(jobId);
		if (!tracked) {
			this.servers.set(jobId, { troubled, since: now, escalated: false, postedAt: now, seenAt: now });
			return troubled ? "start" : undefined;
		}

		tracked.seenAt = now;
		if (troubled && !tracked.troubled) {
			Object.assign(tracked, { troubled: true, since: now, escalated: false, postedAt: now });
			return "start";
		}
		if (!troubled && tracked.troubled) {
			tracked.troubled = false;
			return "recover";
		}
		if (troubled && !tracked.escalated && now - tracked.since >= Config.alerts.escalateMs) {
			tracked.escalated = true;
			tracked.postedAt = now;
			return "escalate";
		}
		if (troubled && now - tracked.postedAt >= Config.alerts.remindMs) {
			tracked.postedAt = now;
			return "remind";
		}
		return undefined;
	}

	/** Servers that stopped reporting have shut down; a later one with the same id starts fresh */
	private forget(now: number) {
		for (const [jobId, tracked] of this.servers)
			if (now - tracked.seenAt > Config.alerts.forgetMs) this.servers.delete(jobId);
	}
}

export type DatabaseTransition = "down" | "up" | undefined;

/**
 * The database as the servers see it, together. Each server reports its own view, so one server's brief failure is
 * not an outage: down once at least half of the servers heard from within `databaseFreshMs` say so, and back up
 * once none of them do. Every server reports in the same minute, so this posts once instead of once per server.
 */
export class DatabaseTracker {
	private readonly views = new Map<string, { up: boolean; at: number }>();
	private down = false;

	update(jobId: string, up: boolean, now: number): DatabaseTransition {
		this.views.set(jobId, { up, at: now });
		for (const [id, view] of this.views) if (now - view.at > Config.alerts.databaseFreshMs) this.views.delete(id);

		const downCount = [...this.views.values()].filter((v) => !v.up).length;
		if (!this.down && downCount > 0 && downCount * 2 >= this.views.size) {
			this.down = true;
			return "down";
		}
		if (this.down && downCount === 0) {
			this.down = false;
			return "up";
		}
		return undefined;
	}

	/** How many of the servers heard from lately see the database down, out of how many */
	tally(): { down: number; of: number } {
		const views = [...this.views.values()];
		return { down: views.filter((v) => !v.up).length, of: views.length };
	}
}

export type AnticheatAlert = { userId: number; kind: string; details?: string; count?: number; jobId?: string };

/** A `game.anticheat` message of a kind in `Config.alerts.urgentAnticheat`, or undefined */
export function UrgentAnticheatFromKafka(envelope: KafkaEnvelope): AnticheatAlert | undefined {
	const data = envelope.data as { userId?: unknown; kind?: unknown; details?: unknown; count?: unknown } | null;
	if (typeof data?.userId !== "number" || typeof data.kind !== "string") return undefined;
	if (!Config.alerts.urgentAnticheat.includes(data.kind)) return undefined;
	return {
		userId: data.userId,
		kind: data.kind,
		details: typeof data.details === "string" ? data.details : undefined,
		count: num(data.count),
		jobId: envelope.server?.jobId,
	};
}

/**
 * Whether a case may ping now: once per `pingCooldownMs` per case, so a burst (every server losing the database,
 * an exploiter retrying) still posts each event but notifies once.
 */
export class PingGate {
	private readonly last = new Map<string, number>();

	allow(key: string, now: number): boolean {
		const last = this.last.get(key);
		if (last !== undefined && now - last < Config.alerts.pingCooldownMs) return false;
		this.last.set(key, now);
		return true;
	}
}

const ASSET_URL = "https://create.roblox.com/store/asset/";

const playerLine = async (userId: number) => {
	const name = (await LookupNames([userId])).get(userId) ?? "unknown";
	return `**Player:** __${name}__ (${userId})`;
};

async function postLoud(alert: LoudAlert): Promise<void> {
	const sound = alert.assetId ? `[${alert.assetId}](${ASSET_URL}${alert.assetId})` : `\`${alert.soundId}\``;
	await LogEvent("Loud audio", LogColor.Warning, [
		await playerLine(alert.userId),
		`**Sound:** ${sound}${alert.volume === undefined ? "" : `　**Volume:** ${alert.volume}`}`,
		`**Loudness:** peak ${Math.round(alert.peak)}, mean ${Math.round(alert.mean)} (normal audio stays under 600)`,
		...(alert.jobId ? [`**Server:** \`${alert.jobId}\``] : []),
	]);
}

const PERFORMANCE_TITLES: Record<Exclude<Transition, undefined | "recover">, string> = {
	start: "Server performance low",
	escalate: "Server performance consistently low",
	remind: "Server performance still low",
};

async function postPerformance(
	stats: ServerStats,
	transition: Exclude<Transition, undefined>,
	problems: string[],
	ping?: string,
): Promise<void> {
	const where = [
		`**Server:** \`${stats.jobId}\``,
		`**Players:** ${stats.players ?? "?"}　**Region:** ${stats.region || "?"}　**Up:** ${stats.uptimeMinutes ?? "?"} min`,
	];
	if (transition === "recover") {
		await LogEvent("Server performance recovered", LogColor.Lift, where);
		return;
	}
	const lasted =
		transition === "escalate" ? [`In trouble for over ${Config.alerts.escalateMs / 60_000} minutes`, ""] : [];
	await LogEvent(
		PERFORMANCE_TITLES[transition],
		LogColor.Alert,
		[...where, "", ...lasted, ...problems],
		undefined,
		ping,
	);
}

async function postDatabase(
	transition: Exclude<DatabaseTransition, undefined>,
	tally: { down: number; of: number },
	ping?: string,
): Promise<void> {
	if (transition === "up") {
		await LogEvent("Database back up", LogColor.Lift, [`Every server heard from reaches it again (${tally.of}).`]);
		return;
	}
	await LogEvent(
		"Database down",
		LogColor.Alert,
		[
			`**${tally.down} of ${tally.of}** server(s) cannot reach the database.`,
			"Saves and loads are failing until it is back.",
		],
		undefined,
		ping,
	);
}

const ANTICHEAT_TITLES: Record<string, string> = {
	admin_remote: "Anticheat: admin command from a non-admin (auto-banned)",
	integrity: "Anticheat: client integrity check failed (auto-banned)",
};

async function postAnticheat(alert: AnticheatAlert, ping?: string): Promise<void> {
	await LogEvent(
		ANTICHEAT_TITLES[alert.kind] ?? `Anticheat: ${alert.kind}`,
		LogColor.Alert,
		[
			await playerLine(alert.userId),
			...(alert.count && alert.count > 1 ? [`**Times:** ${alert.count}`] : []),
			...(alert.jobId ? [`**Server:** \`${alert.jobId}\``] : []),
		],
		alert.details,
		ping,
	);
}

// the WebSocket's read-back after a reconnect can deliver a message a second time
const seen = new Set<string>();
const firstTime = (eventId: string) => {
	if (seen.has(eventId)) return false;
	seen.add(eventId);
	if (seen.size > 2000) seen.delete(seen.values().next().value as string);
	return true;
};

export function StartGameAlerts(): void {
	const loudPosts = new RateWindow(Config.alerts.loudWindowMs);
	const performance = new PerformanceTracker();
	const database = new DatabaseTracker();
	const pings = new PingGate();
	const ping = (key: string) => (pings.allow(key, Date.now()) ? Config.alerts.pingUserId : undefined);

	KafkaSubscribe(["game.block_content.loud", "game.server_stats", "game.anticheat"], (envelope) => {
		if (!firstTime(envelope.eventId)) return;

		if (envelope.topic === "game.block_content.loud") {
			const alert = LoudFromKafka(envelope);
			if (!alert) return;
			const key = String(alert.userId);
			if (loudPosts.peek(key).count >= Config.alerts.loudPerPlayer) return;
			loudPosts.hit(key);
			void postLoud(alert);
			return;
		}

		if (envelope.topic === "game.anticheat") {
			const alert = UrgentAnticheatFromKafka(envelope);
			// keyed by player and kind: two exploiters each ping, one retrying pings once
			if (alert) void postAnticheat(alert, ping(`anticheat:${alert.userId}:${alert.kind}`));
			return;
		}

		const stats = StatsFromKafka(envelope);
		if (!stats) return;
		const now = Date.now();

		if (stats.databaseUp !== undefined) {
			const transition = database.update(stats.jobId, stats.databaseUp, now);
			if (transition)
				void postDatabase(transition, database.tally(), transition === "down" ? ping("database") : undefined);
		}

		const problems = Problems(stats);
		const transition = performance.update(stats.jobId, problems.length > 0, now);
		if (transition) {
			const notify = transition === "escalate" ? ping(`performance:${stats.jobId}`) : undefined;
			void postPerformance(stats, transition, problems, notify);
		}
	});
}
