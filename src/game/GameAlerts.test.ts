import { describe, expect, test } from "bun:test";
import { Config } from "@/Config.ts";
import {
	DatabaseTracker,
	heavyEffectFromKafka,
	isMassTnt,
	judgedForPerformance,
	lagMachinePings,
	lagRideFromKafka,
	loudFromKafka,
	PerformanceTracker,
	PingGate,
	reportFromKafka,
	serverProblems,
	statsFromKafka,
	urgentAnticheatFromKafka,
} from "@/game/GameAlerts.ts";
import type { KafkaEnvelope } from "@/game/Kafka.ts";

const envelope = (topic: string, data: unknown): KafkaEnvelope => ({
	eventId: "e",
	topic,
	at: 0,
	server: { jobId: "job", placeVersion: 1 },
	data,
});

describe("loud audio", () => {
	test("reads the sound, its asset id and the server", () => {
		const alert = loudFromKafka(
			envelope("game.block_content.loud", {
				userId: 1,
				block: "speaker",
				soundId: "rbxassetid://123",
				volume: 1,
				peak: 1200,
				mean: 800,
			}),
		);
		expect(alert).toEqual({
			userId: 1,
			soundId: "rbxassetid://123",
			assetId: "123",
			volume: 1,
			peak: 1200,
			mean: 800,
			jobId: "job",
		});
	});

	test("a speaker turned down, or a malformed message, is not posted", () => {
		expect(loudFromKafka(envelope("t", { userId: 1, soundId: "1", volume: 0.01 }))).toBeUndefined();
		expect(loudFromKafka(envelope("t", { soundId: "1" }))).toBeUndefined();
		expect(loudFromKafka(envelope("t", null))).toBeUndefined();
	});
});

describe("heavy effects", () => {
	test("reads TNT with its window, and particles with their emitters", () => {
		expect(
			heavyEffectFromKafka(envelope("game.heavy_effects", { userId: 1, kind: "tnt", count: 42, seconds: 10 })),
		).toEqual({ userId: 1, kind: "tnt", count: 42, seconds: 10, emitters: undefined, jobId: "job" });
		expect(
			heavyEffectFromKafka(
				envelope("game.heavy_effects", { userId: 2, kind: "particles", count: 25000, emitters: 4 }),
			),
		).toEqual({ userId: 2, kind: "particles", count: 25000, seconds: undefined, emitters: 4, jobId: "job" });
	});

	test("an unknown kind, or a malformed message, is not posted", () => {
		expect(heavyEffectFromKafka(envelope("t", { userId: 1, kind: "lasers", count: 5 }))).toBeUndefined();
		expect(heavyEffectFromKafka(envelope("t", { kind: "tnt", count: 5 }))).toBeUndefined();
		expect(heavyEffectFromKafka(envelope("t", null))).toBeUndefined();
	});
});

describe("lag machine rides", () => {
	test("reads the score the game sent, and the server", () => {
		expect(
			lagRideFromKafka(
				envelope("game.lag_machine", { userId: 3, score: 125, kind: "tnt", count: 100, kinds: 4 }),
			),
		).toEqual({ userId: 3, score: 125, kind: "tnt", count: 100, kinds: 4, jobId: "job" });
	});

	test("a message missing a field is not posted", () => {
		expect(lagRideFromKafka(envelope("t", { userId: 3, kind: "tnt", count: 100, kinds: 4 }))).toBeUndefined();
		expect(lagRideFromKafka(envelope("t", { userId: 3, score: 125, count: 100, kinds: 4 }))).toBeUndefined();
		expect(lagRideFromKafka(envelope("t", null))).toBeUndefined();
	});
});

describe("server performance", () => {
	const stats = (data: Record<string, unknown>) => {
		const s = statsFromKafka(envelope("game.server_stats", { uptimeMinutes: 30, ...data }));
		if (!s) throw new Error("unreadable");
		return s;
	};

	test("a healthy server, or one still starting, has no problems", () => {
		expect(serverProblems(stats({ highLoad: false, slowSeconds: 0.5, memoryMb: 1500 }))).toEqual([]);
		expect(serverProblems(stats({ uptimeMinutes: 1, highLoad: true, slowSeconds: 30 }))).toEqual([]);
	});

	test("a server with one player or none is not judged, nor is one that sends no count", () => {
		expect(judgedForPerformance(stats({ players: 0 }))).toBe(false);
		expect(judgedForPerformance(stats({ players: 1 }))).toBe(false);
		expect(judgedForPerformance(stats({ players: 2 }))).toBe(true);
		expect(judgedForPerformance(stats({}))).toBe(true);
	});

	test("each threshold crossed is its own line", () => {
		const problems = serverProblems(
			stats({
				highLoad: true,
				physicsFpsMean: 30,
				slowSeconds: Config.alerts.slowSeconds,
				memoryMb: Config.alerts.memoryMb,
			}),
		);
		expect(problems).toHaveLength(3);
	});

	test("posted on entering trouble, escalated once it lasts, reminded, then once on recovery", () => {
		// stats arrive every minute, as the game sends them
		const minute = 60_000;
		const { escalateMs, remindMs } = Config.alerts;
		const tracker = new PerformanceTracker();
		expect(tracker.update("a", false, 0)).toBeUndefined();
		expect(tracker.update("a", true, minute)).toBe("start");
		const transitions: Record<number, string> = {};
		const end = minute + escalateMs + remindMs;
		for (let t = 2 * minute; t <= end; t += minute) {
			const transition = tracker.update("a", true, t);
			if (transition) transitions[t] = transition;
		}
		expect(transitions).toEqual({ [minute + escalateMs]: "escalate", [end]: "remind" });
		expect(tracker.update("a", false, end + minute)).toBe("recover");
		expect(tracker.update("a", false, end + 2 * minute)).toBeUndefined();
	});

	test("a server that dips and recovers before escalateMs never escalates", () => {
		const minute = 60_000;
		const tracker = new PerformanceTracker();
		expect(tracker.update("a", true, 0)).toBe("start");
		expect(tracker.update("a", false, minute)).toBe("recover");
		for (let t = 2 * minute; t <= Config.alerts.escalateMs + 2 * minute; t += minute) {
			expect(tracker.update("a", t % (2 * minute) === 0, t)).not.toBe("escalate");
		}
	});

	test("a server that went quiet is forgotten, so its id starts fresh", () => {
		const tracker = new PerformanceTracker();
		expect(tracker.update("a", true, 0)).toBe("start");
		expect(tracker.update("b", false, Config.alerts.forgetMs + 1)).toBeUndefined();
		expect(tracker.update("a", true, Config.alerts.forgetMs + 2)).toBe("start");
	});
});

describe("database", () => {
	test("one server's blip is not an outage; half the servers is, and it posts once", () => {
		const db = new DatabaseTracker();
		expect(db.update("a", true, 0)).toBeUndefined();
		expect(db.update("b", true, 0)).toBeUndefined();
		expect(db.update("c", false, 0)).toBeUndefined(); // 1 of 3
		expect(db.update("a", false, 1)).toBe("down"); // 2 of 3
		expect(db.update("b", false, 2)).toBeUndefined(); // already down
		expect(db.tally()).toEqual({ down: 3, of: 3 });
		expect(db.update("a", true, 3)).toBeUndefined();
		expect(db.update("b", true, 4)).toBeUndefined();
		expect(db.update("c", true, 5)).toBe("up");
	});

	test("a lone server's view decides, and a server gone quiet stops counting", () => {
		const db = new DatabaseTracker();
		expect(db.update("a", false, 0)).toBe("down");
		// a stopped reporting down; b, reporting fresh, sees it up
		expect(db.update("b", true, Config.alerts.databaseFreshMs + 1)).toBe("up");
	});
});

describe("anticheat", () => {
	test("only the urgent kinds are picked up", () => {
		const event = (kind: string) => envelope("game.anticheat", { userId: 7, kind, details: "ran ban" });
		expect(urgentAnticheatFromKafka(event("admin_remote"))).toEqual({
			userId: 7,
			kind: "admin_remote",
			details: "ran ban",
			count: undefined,
			jobId: "job",
		});
		expect(urgentAnticheatFromKafka(event("integrity"))?.kind).toBe("integrity");
		expect(urgentAnticheatFromKafka(event("remote_burst"))).toBeUndefined();
	});
});

test("a case pings once per cooldown, each case on its own", () => {
	const gate = new PingGate();
	expect(gate.allow("database", 0)).toBe(true);
	expect(gate.allow("database", 1)).toBe(false);
	expect(gate.allow("anticheat:7:admin_remote", 1)).toBe(true);
	expect(gate.allow("database", Config.alerts.pingCooldownMs)).toBe(true);
});

test("a player's TNT report pings once it is the massTnt.reports-th in the window, particles never", () => {
	const tnt = { userId: 1, kind: "tnt" as const, count: 30, seconds: 10 };
	const { reports } = Config.alerts.massTnt;
	expect(isMassTnt(tnt, reports - 1)).toBe(false);
	expect(isMassTnt(tnt, reports)).toBe(true);
	expect(isMassTnt({ ...tnt, kind: "particles", count: 25000 }, reports)).toBe(false);
});

test("mass TNT is reachable: the game reports a player's TNT at most once a minute", () => {
	const { reports, windowMs } = Config.alerts.massTnt;
	expect((reports - 1) * 60_000).toBeLessThan(windowMs);
});

test("a confident lag machine pings its second user too", () => {
	const { pingUserId, lagMachine } = Config.alerts;
	expect(lagMachinePings(lagMachine.confidentScore - 1)).toEqual([pingUserId]);
	expect(lagMachinePings(lagMachine.confidentScore)).toEqual([pingUserId, Config.alerts.alsoPingUserId]);
});

test("a player report reads both players, the reason and the server", () => {
	const data = { reporterId: 1, targetId: 2, targetName: "Two", reason: "griefing", body: "broke my build" };
	expect(reportFromKafka(envelope("game.player_report", data))).toEqual({ ...data, jobId: "job" });
	expect(reportFromKafka(envelope("t", { ...data, targetId: undefined }))).toBeUndefined();
	expect(reportFromKafka(envelope("t", null))).toBeUndefined();
});
