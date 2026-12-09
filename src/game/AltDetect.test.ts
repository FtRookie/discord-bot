import { describe, expect, test } from "bun:test";
import { compare, handoffs, namesAlike, overlapMs, profile } from "@/game/AltDetect.ts";
import type { Session } from "@/game/PlayerSessions.ts";

const MIN = 60_000;
const at = (start: number, end: number, open = false): Session => ({ start: start * MIN, end: end * MIN, open });
const user = (id: number, name: string, displayName = name) => ({ id, name, displayName });

describe("alt detection", () => {
	test("names read alike through numbers, underscores and case", () => {
		expect(namesAlike("Derger12", "derger_99")).toBe(true);
		expect(namesAlike("CoolBuilder", "CoolBuilderAlt")).toBe(true);
		expect(namesAlike("CoolBuilder", "Planes4Life")).toBe(false);
		expect(namesAlike("abc", "abc")).toBe(false);
	});

	test("a handoff is a leave followed closely by the other's join, either way round", () => {
		const main = [at(0, 60), at(200, 260)];
		const alt = [at(62, 120), at(140, 199)];
		expect(handoffs(main, alt, 5 * MIN)).toBe(2);
		expect(handoffs(main, [at(100, 150)], 5 * MIN)).toBe(0);
		expect(handoffs([at(0, 60, true)], [at(61, 70)], 5 * MIN)).toBe(0);
	});

	test("time online together adds up across sessions", () => {
		expect(overlapMs([at(0, 60)], [at(30, 90), at(50, 55)])).toBe(35 * MIN);
	});

	test("clues tie an account to a banned one", () => {
		const banned = profile(user(1, "Derger"), { sessions: [at(0, 60)], discordId: "9", bannedAt: 100 * MIN });
		const alt = profile(user(2, "Derger2"), { sessions: [at(61, 90)], discordId: "9", firstSeen: 200 * MIN });
		const texts = compare(alt, banned).map((c) => c.text);
		expect(texts).toEqual([
			"both are /verify-linked to <@9>",
			`name "Derger2" is close to **Derger**'s`,
			"first seen in game 2h after the ban",
			"one left and the other joined within 5 min, 1×",
		]);
		const stranger = profile(user(3, "Planes4Life"), { sessions: [at(500, 600)], firstSeen: 0 });
		expect(compare(stranger, banned)).toEqual([]);
	});

	test("handoffs alone tie nothing: they only back up another clue", () => {
		const banned = profile(user(1, "JonathenPork"), { sessions: [at(0, 60), at(120, 180), at(240, 300)] });
		const regular = profile(user(2, "Weeponing"), { sessions: [at(62, 118), at(182, 238), at(302, 360)] });
		expect(compare(regular, banned)).toEqual([]);
	});
});
