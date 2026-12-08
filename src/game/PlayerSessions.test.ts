import { describe, expect, test } from "bun:test";
import { minutesByHour, pairSessions } from "@/game/PlayerSessions.ts";

const HOUR = 60 * 60_000;
const day = Date.UTC(2026, 11, 1);

describe("player sessions", () => {
	test("a join and a leave on one server make a session; a leave alone starts its minutes before", () => {
		const sessions = pairSessions(
			[
				{ at: day + HOUR, joined: true, jobId: "a" },
				{ at: day + 2 * HOUR, joined: false, jobId: "a", minutes: 60 },
				{ at: day + 5 * HOUR, joined: false, jobId: "b", minutes: 30 },
			],
			day + 10 * HOUR,
		);
		expect(sessions).toEqual([
			{ start: day + HOUR, end: day + 2 * HOUR, jobId: "a", open: false },
			{ start: day + 4.5 * HOUR, end: day + 5 * HOUR, jobId: "b", open: false },
		]);
	});

	test("only the newest unmatched join is still on, and only if recent", () => {
		const events = [
			{ at: day, joined: true, jobId: "a" },
			{ at: day + HOUR, joined: true, jobId: "b" },
		];
		expect(pairSessions(events, day + 2 * HOUR)).toEqual([
			{ start: day + HOUR, end: day + 2 * HOUR, jobId: "b", open: true },
		]);
		expect(pairSessions(events, day + 20 * HOUR)).toEqual([]);
	});

	test("minutes fall into the hours they span, shifted by the offset", () => {
		const session = { start: day + 23.5 * HOUR, end: day + 25 * HOUR, open: false };
		const utc = minutesByHour([session], 0);
		expect(utc[23]).toBe(30);
		expect(utc[0]).toBe(60);
		const plus2 = minutesByHour([session], 2);
		expect(plus2[1]).toBe(30);
		expect(plus2[2]).toBe(60);
		expect(minutesByHour([session], -5)[18]).toBe(30);
	});
});
