import { Config } from "@/Config.ts";
import { LogColor, logEvent } from "@/discord/Log.ts";
import { kindCounts, kindLines } from "@/game/builds/BlockKinds.ts";
import { renderPlot } from "@/game/builds/RenderPlot.ts";
import { probeServerKind } from "@/game/GameCommands.ts";
import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";
import { findLagMachines, type LagMachine } from "@/game/LagMachines.ts";
import { lookupNames } from "@/game/RobloxUsers.ts";
import { RateWindow } from "@/util/RateLimit.ts";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

type LoudAlert = {
	userId: number;
	soundId: string;
	assetId?: string;
	volume?: number;
	peak: number;
	mean: number;
	jobId?: string;
};

export function loudFromKafka(envelope: KafkaEnvelope): LoudAlert | undefined {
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

type HeavyEffectAlert = {
	userId: number;
	kind: "tnt" | "particles";
	count: number;
	seconds?: number;
	emitters?: number;
	jobId?: string;
};

export function heavyEffectFromKafka(envelope: KafkaEnvelope): HeavyEffectAlert | undefined {
	const data = envelope.data as Record<string, unknown> | null;
	if (typeof data?.userId !== "number" || typeof data.count !== "number") return undefined;
	if (data.kind !== "tnt" && data.kind !== "particles") return undefined;
	return {
		userId: data.userId,
		kind: data.kind,
		count: data.count,
		seconds: num(data.seconds),
		emitters: num(data.emitters),
		jobId: envelope.server?.jobId,
	};
}

type LagRideAlert = { userId: number; score: number; kind: string; count: number; kinds: number; jobId?: string };

/** A ride the game scored as a lag machine, with the same LagScore that /detect lag reads from uploads */
export function lagRideFromKafka(envelope: KafkaEnvelope): LagRideAlert | undefined {
	const data = envelope.data as Record<string, unknown> | null;
	const [score, count, kinds] = [num(data?.score), num(data?.count), num(data?.kinds)];
	if (typeof data?.userId !== "number" || typeof data.kind !== "string") return undefined;
	if (score === undefined || count === undefined || kinds === undefined) return undefined;
	return { userId: data.userId, score, kind: data.kind, count, kinds, jobId: envelope.server?.jobId };
}

type PlayerReport = {
	reporterId: number;
	targetId: number;
	targetName: string;
	reason: string;
	body: string;
	jobId?: string;
};

export function reportFromKafka(envelope: KafkaEnvelope): PlayerReport | undefined {
	const data = envelope.data as Record<string, unknown> | null;
	if (typeof data?.reporterId !== "number" || typeof data.targetId !== "number") return undefined;
	const text = (v: unknown) => (typeof v === "string" ? v : "");
	return {
		reporterId: data.reporterId,
		targetId: data.targetId,
		targetName: text(data.targetName),
		reason: text(data.reason),
		body: text(data.body),
		jobId: envelope.server?.jobId,
	};
}

type ServerStats = {
	jobId: string;
	players?: number;
	region?: string;
	uptimeMinutes?: number;
	memoryMb?: number;
	physicsFpsMean?: number;
	slowSeconds?: number;
	highLoad?: boolean;
	databaseUp?: boolean; // this server's own view: false after a database request failed, until one succeeds
};

export function statsFromKafka(envelope: KafkaEnvelope): ServerStats | undefined {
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
		slowSeconds: num(data.slowSeconds),
		highLoad: data.highLoad === true,
		databaseUp: typeof data.databaseUp === "boolean" ? data.databaseUp : undefined,
	};
}

/** A server with one player or none lags only for that player; one that sends no count is still judged. */
export const judgedForPerformance = (stats: ServerStats) => stats.players === undefined || stats.players > 1;

export function serverProblems(stats: ServerStats): string[] {
	if ((stats.uptimeMinutes ?? 0) < Config.alerts.minUptimeMinutes) return [];
	const problems: string[] = [];
	// the game's own flag: a full window of physics averaging under 45 fps
	if (stats.highLoad) problems.push(`High load: physics averaging **${(stats.physicsFpsMean ?? 0).toFixed(1)}** fps`);
	if (stats.slowSeconds !== undefined && stats.slowSeconds >= Config.alerts.slowSeconds)
		problems.push(`Stutter: **${stats.slowSeconds.toFixed(1)} s** of the last minute under 20 fps`);
	if (stats.memoryMb !== undefined && stats.memoryMb >= Config.alerts.memoryMb)
		problems.push(`Memory: **${Math.round(stats.memoryMb)} MB**`);
	return problems;
}

type Transition = "start" | "escalate" | "remind" | "recover" | undefined;

type Tracked = { troubled: boolean; since: number; escalated: boolean; postedAt: number; seenAt: number };

/** Per-server alert state: posts on entering trouble, escalation, each reminder and recovery, not every report */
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

	// stopped reporting = shut down; a later server with the same id starts fresh
	private forget(now: number) {
		for (const [jobId, tracked] of this.servers)
			if (now - tracked.seenAt > Config.alerts.forgetMs) this.servers.delete(jobId);
	}
}

type DatabaseTransition = "down" | "up" | undefined;

/** Database state across servers' views: one server's brief failure is not an outage; posts once, not per server */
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

	tally(): { down: number; of: number } {
		const views = [...this.views.values()];
		return { down: views.filter((v) => !v.up).length, of: views.length };
	}
}

type AnticheatAlert = { userId: number; kind: string; details?: string; count?: number; jobId?: string };

export function urgentAnticheatFromKafka(envelope: KafkaEnvelope): AnticheatAlert | undefined {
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

/** One ping per `pingCooldownMs` per case, so a burst still posts each event but notifies once */
export class PingGate {
	private readonly last = new Map<string, number>();

	allow(key: string, now: number): boolean {
		const last = this.last.get(key);
		if (last !== undefined && now - last < Config.alerts.pingCooldownMs) return false;
		this.last.set(key, now);
		return true;
	}
}

/** Whether a player's TNT report, the `reports`th in the window, is mass TNT again and again */
export const isMassTnt = (alert: HeavyEffectAlert, reports: number): boolean =>
	alert.kind === "tnt" && reports >= Config.alerts.massTnt.reports;

const onlyOffPrivate = async (jobId: string | undefined, post: () => Promise<void>): Promise<void> => {
	if (jobId && (await probeServerKind(jobId)) === "private") return;
	await post();
};

/** Who a lag machine post pings, once its case is past the cooldown */
export const lagMachinePings = (score: number): string[] => [
	Config.alerts.pingUserId,
	...(score >= Config.alerts.lagMachine.confidentScore ? [Config.alerts.alsoPingUserId] : []),
];

const REPORT_PINGS = [Config.alerts.pingUserId, Config.alerts.alsoPingUserId];

const ASSET_URL = "https://create.roblox.com/store/asset/";

const playerLine = async (userId: number, label = "Player") => {
	const name = (await lookupNames([userId])).get(userId) ?? "unknown";
	return `**${label}:** __${name}__ (\`${userId}\`)`;
};

async function postLoud(alert: LoudAlert): Promise<void> {
	const sound = alert.assetId ? `[${alert.assetId}](${ASSET_URL}${alert.assetId})` : `\`${alert.soundId}\``;
	await logEvent("Loud audio", LogColor.Warning, [
		await playerLine(alert.userId),
		`**Sound:** ${sound}${alert.volume === undefined ? "" : `　**Volume:** ${alert.volume}`}`,
		`**Loudness:** peak ${Math.round(alert.peak)}, mean ${Math.round(alert.mean)} (normal audio stays under 600)`,
		...(alert.jobId ? [`**Server:** \`${alert.jobId}\``] : []),
	]);
}

async function postHeavyEffect(alert: HeavyEffectAlert, massReports?: number, ping?: string): Promise<void> {
	const amount =
		alert.kind === "tnt"
			? `**TNT detonated:** ${alert.count}${alert.seconds === undefined ? "" : ` in ${alert.seconds} s`}`
			: `**Particles alive:** about ${alert.count.toLocaleString("en-US")}${alert.emitters === undefined ? "" : ` from ${alert.emitters} emitter(s)`}`;
	const repeated = massReports !== undefined;
	await logEvent(
		repeated ? "Lots of TNT, again and again" : alert.kind === "tnt" ? "Lots of TNT" : "Lots of particles",
		repeated ? LogColor.Alert : LogColor.Warning,
		[
			await playerLine(alert.userId),
			amount,
			...(repeated ? [`**Reports:** ${massReports} in ${Config.alerts.massTnt.windowMs / 60_000} min`] : []),
			...(alert.jobId ? [`**Server:** \`${alert.jobId}\``] : []),
		],
		undefined,
		ping,
	);
}

async function postReport(report: PlayerReport, ping?: string[]): Promise<void> {
	await logEvent(
		"Player report",
		LogColor.Warning,
		[
			await playerLine(report.targetId, "Against"),
			...(report.targetName ? [`-# in game as ${report.targetName}`] : []),
			await playerLine(report.reporterId, "By"),
			`**Reason:** ${report.reason || "none given"}`,
			...(report.jobId ? [`**Server:** \`${report.jobId}\``] : []),
		],
		report.body,
		ping,
	);
}

async function postLagRide(alert: LagRideAlert): Promise<void> {
	await logEvent("Lag machine ride", LogColor.Warning, [
		await playerLine(alert.userId),
		`**Score:** ${Math.round(alert.score)} (${alert.count} ${alert.kind} over ${alert.kinds} kinds); flagged from ${Config.alerts.lagMachine.minScore}`,
		...(alert.jobId ? [`**Server:** \`${alert.jobId}\``] : []),
		"-# Render it with /builds target:<JobId> player:<id>",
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
		await logEvent("Server performance recovered", LogColor.Lift, where);
		return;
	}
	const lasted =
		transition === "escalate" ? [`In trouble for over ${Config.alerts.escalateMs / 60_000} minutes`, ""] : [];
	await logEvent(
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
		await logEvent("Database back up", LogColor.Lift, [`Every server heard from reaches it again (${tally.of}).`]);
		return;
	}
	await logEvent(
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
	integrity: "Anticheat: client integrity check failed (kicked)",
};

async function postAnticheat(alert: AnticheatAlert, ping?: string): Promise<void> {
	await logEvent(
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

const RENDER_TIMEOUT_MS = 60_000;

async function postLagMachine(jobId: string, server: string, machine: LagMachine, ping?: string[]): Promise<void> {
	const { plot, score, count, kind, kinds } = machine;
	const render = await renderPlot(plot, AbortSignal.timeout(RENDER_TIMEOUT_MS)).catch((err: unknown) => ({
		error: String(err),
	}));
	if ("error" in render) console.error(`[alerts] rendering a lag machine on ${jobId} failed: ${render.error}`);
	await logEvent(
		"Potential lag machine",
		LogColor.Alert,
		[
			`Potential lag machine in \`${jobId}\`${server} consisting of:`,
			await playerLine(plot.ownerId),
			"```",
			...kindLines(plot.blocks, 1500),
			"```",
			`-# Score ${Math.round(score)} (${count} ${kind} over ${kinds} kinds); flagged from ${Config.alerts.lagMachine.minScore}, confident from ${Config.alerts.lagMachine.confidentScore}`,
		],
		undefined,
		ping,
		"png" in render ? render.png : undefined,
	);
}

const scanning = new Set<string>();

const MAX_POSTED = 500;
// server and owner → the build's block counts when last posted, so a server that struggles again reposts only a changed build
const posted = new Map<string, string>();

function isNewBuild(jobId: string, machine: LagMachine): boolean {
	const key = `${jobId}:${machine.plot.ownerId}`;
	const counts = kindCounts(machine.plot.blocks).join(";");
	if (posted.get(key) === counts) return false;
	posted.delete(key);
	posted.set(key, counts);
	if (posted.size > MAX_POSTED) posted.delete(posted.keys().next().value as string);
	return true;
}

// a server that starts struggling has its builds scored, once at a time; solo servers lag nobody else
async function checkLagMachines(stats: ServerStats, ping: (key: string) => string | undefined): Promise<void> {
	const { jobId, players } = stats;
	if (players === undefined || players < 2 || scanning.has(jobId)) return;
	scanning.add(jobId);
	try {
		const { kind, machines } = await findLagMachines(jobId);
		if (kind === "private") return;
		const server = ` [${kind ?? "kind unknown"}, ${players} players]`;
		for (const machine of machines.filter((m) => isNewBuild(jobId, m)))
			await postLagMachine(
				jobId,
				server,
				machine,
				ping(`lagmachine:${jobId}:${machine.plot.ownerId}`) ? lagMachinePings(machine.score) : undefined,
			);
	} catch (err) {
		console.error(`[alerts] scanning ${jobId} for lag machines failed:`, err);
	} finally {
		scanning.delete(jobId);
	}
}

// the WebSocket's read-back after a reconnect can deliver a message a second time
const seen = new Set<string>();
const firstTime = (eventId: string) => {
	if (seen.has(eventId)) return false;
	seen.add(eventId);
	if (seen.size > 2000) seen.delete(seen.values().next().value as string);
	return true;
};

export function startGameAlerts(): void {
	const loudPosts = new RateWindow(Config.alerts.loudWindowMs);
	const heavyPosts = new RateWindow(Config.alerts.heavyWindowMs);
	const tntReports = new RateWindow(Config.alerts.massTnt.windowMs);
	const performance = new PerformanceTracker();
	const database = new DatabaseTracker();
	const pings = new PingGate();
	const ping = (key: string) => (pings.allow(key, Date.now()) ? Config.alerts.pingUserId : undefined);

	kafkaSubscribe(
		[
			"game.block_content.loud",
			"game.heavy_effects",
			"game.lag_machine",
			"game.server_stats",
			"game.anticheat",
			"game.player_report",
		],
		(envelope) => {
			if (!firstTime(envelope.eventId)) return;

			if (envelope.topic === "game.block_content.loud") {
				const alert = loudFromKafka(envelope);
				if (!alert) return;
				const key = String(alert.userId);
				if (loudPosts.peek(key).count >= Config.alerts.loudPerPlayer) return;
				loudPosts.hit(key);
				void postLoud(alert);
				return;
			}

			if (envelope.topic === "game.heavy_effects") {
				const alert = heavyEffectFromKafka(envelope);
				if (!alert) return;
				void onlyOffPrivate(alert.jobId, async () => {
					const reports = alert.kind === "tnt" ? tntReports.hit(String(alert.userId)).count : 0;
					const repeated = isMassTnt(alert, reports) ? ping(`tnt:${alert.userId}`) : undefined;
					const key = `${alert.userId}:${alert.kind}`;
					if (!repeated && heavyPosts.peek(key).count >= Config.alerts.heavyPerPlayer) return;
					heavyPosts.hit(key);
					await postHeavyEffect(alert, repeated ? reports : undefined, repeated);
				});
				return;
			}

			if (envelope.topic === "game.lag_machine") {
				const alert = lagRideFromKafka(envelope);
				if (!alert) return;
				void onlyOffPrivate(alert.jobId, async () => {
					const key = `${alert.userId}:lag`;
					if (heavyPosts.peek(key).count >= Config.alerts.heavyPerPlayer) return;
					heavyPosts.hit(key);
					await postLagRide(alert);
				});
				return;
			}

			if (envelope.topic === "game.player_report") {
				const report = reportFromKafka(envelope);
				// the game takes at most 3 reports per player per 10 min; pinged once per reporter per cooldown
				if (report)
					void onlyOffPrivate(report.jobId, () =>
						postReport(report, ping(`report:${report.reporterId}`) ? REPORT_PINGS : undefined),
					);
				return;
			}

			if (envelope.topic === "game.anticheat") {
				const alert = urgentAnticheatFromKafka(envelope);
				// keyed by player and kind: two exploiters each ping, one retrying pings once
				if (!alert) return;
				const pings = Config.alerts.pingAnticheat.includes(alert.kind);
				void onlyOffPrivate(alert.jobId, () =>
					postAnticheat(alert, pings ? ping(`anticheat:${alert.userId}:${alert.kind}`) : undefined),
				);
				return;
			}

			const stats = statsFromKafka(envelope);
			if (!stats) return;
			const now = Date.now();

			if (stats.databaseUp !== undefined) {
				const transition = database.update(stats.jobId, stats.databaseUp, now);
				if (transition)
					void postDatabase(
						transition,
						database.tally(),
						transition === "down" ? ping("database") : undefined,
					);
			}

			if (!judgedForPerformance(stats)) return;
			const problems = serverProblems(stats);
			const transition = performance.update(stats.jobId, problems.length > 0, now);
			if (transition)
				void onlyOffPrivate(stats.jobId, async () => {
					const notify = transition === "escalate" ? ping(`performance:${stats.jobId}`) : undefined;
					await postPerformance(stats, transition, problems, notify);
					if (transition === "start") await checkLagMachines(stats, ping);
				});
		},
	);
}
