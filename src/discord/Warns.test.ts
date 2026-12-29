import { afterEach, describe, expect, test } from "bun:test";
import type { User } from "discord.js";
import { Config } from "@/Config.ts";
import {
	activeWarns,
	addWarn,
	parseCaseId,
	parseWarnCommand,
	punishmentFor,
	removeCase,
	splitTarget,
	warnsEmbed,
} from "@/discord/Warns.ts";
import { db } from "@/util/Database.ts";

const ID = "111111111111111111";
const MOD = "222222222222222222";

afterEach(() => {
	db.run(`DELETE FROM warns`);
});

const warn = (at: number, kind: "verbal" | "warn" | "mute" = "warn") =>
	addWarn({ discordId: ID, kind, reason: "spam", moderatorId: MOD, at, messageUrl: null });

describe("activeWarns", () => {
	test("drops entries older than the expiry, newest first", () => {
		const now = 10 * Config.warns.expiryMs;
		warn(now - Config.warns.expiryMs); // exactly at the edge: expired
		warn(now - Config.warns.expiryMs + 1, "verbal");
		warn(now - 1000, "mute");
		const active = activeWarns(ID, now);
		expect(active.map((w) => w.kind)).toEqual(["mute", "verbal"]);
	});

	test("each entry gets the next case number", () => {
		const first = addWarn({ discordId: ID, kind: "warn", reason: "a", moderatorId: MOD, at: 1, messageUrl: null });
		const second = addWarn({ discordId: ID, kind: "warn", reason: "b", moderatorId: MOD, at: 2, messageUrl: null });
		expect(second).toBe(first + 1);
	});

	test("only the given member's", () => {
		warn(Date.now());
		expect(activeWarns("333333333333333333")).toEqual([]);
	});
});

describe("punishmentFor", () => {
	test("30m, 5h, 24h, 7d, then a ban", () => {
		const minutes = (strikes: number) => {
			const p = punishmentFor(strikes);
			return p.kind === "mute" ? p.ms / 60_000 : p.kind;
		};
		expect([1, 2, 3, 4, 5, 6, 7].map(minutes)).toEqual(["none", 30, 300, 1440, 10080, "ban", "ban"]);
	});
});

describe("parseWarnCommand", () => {
	test("matches the exact word", () => {
		expect(parseWarnCommand("!warn <@1> spam")).toEqual({ word: "warn", rest: "<@1> spam" });
		expect(parseWarnCommand("!warns <@1>")).toEqual({ word: "warns", rest: "<@1>" });
		expect(parseWarnCommand("!VERBAL")).toEqual({ word: "verbal", rest: "" });
		expect(parseWarnCommand("!unwarn #3")).toEqual({ word: "unwarn", rest: "#3" });
		expect(parseWarnCommand("!warning x")).toBeUndefined();
		expect(parseWarnCommand("hey !warn")).toBeUndefined();
	});
});

describe("splitTarget", () => {
	test("takes a leading mention or ID", () => {
		expect(splitTarget(`<@${ID}> being rude`)).toEqual({ id: ID, rest: "being rude" });
		expect(splitTarget(`<@!${ID}>`)).toEqual({ id: ID, rest: "" });
		expect(splitTarget(`${ID} x`)).toEqual({ id: ID, rest: "x" });
		expect(splitTarget("being rude")).toEqual({ rest: "being rude" });
	});
});

describe("warnsEmbed", () => {
	test("stays under the description limit", () => {
		const now = Date.now();
		for (let i = 0; i < 40; i++) {
			addWarn({
				discordId: ID,
				kind: "warn",
				reason: "x".repeat(500),
				moderatorId: MOD,
				at: now - i,
				messageUrl: null,
			});
		}
		const description = warnsEmbed({ id: ID, tag: "someone" }, activeWarns(ID, now)).data.description ?? "";
		expect(description.length).toBeLessThan(4096);
		expect(description).toContain("40 warnings");
		expect(description).toContain("more");
	});
});

describe("removeCase", () => {
	const moderator = { id: MOD, tag: "mod" } as User;

	test("takes the case off the record and returns it", async () => {
		const id = addWarn({
			discordId: ID,
			kind: "warn",
			reason: "spam",
			moderatorId: MOD,
			at: Date.now(),
			messageUrl: null,
		});
		const removed = await removeCase(id, moderator, "mistake");
		expect(removed.id).toBe(id);
		expect(activeWarns(ID)).toEqual([]);
	});

	test("refuses a case that doesn't exist", async () => {
		await expect(removeCase(999_999, moderator, "")).rejects.toThrow("no case #999999");
	});
});

describe("parseCaseId", () => {
	test("takes 12 or #12", () => {
		expect(parseCaseId("12")).toBe(12);
		expect(parseCaseId("#12")).toBe(12);
		expect(() => parseCaseId("abc")).toThrow();
		expect(() => parseCaseId("")).toThrow();
	});
});
