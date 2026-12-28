import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Guild } from "discord.js";
import { Config } from "@/Config.ts";
import { linkAccount, linkByRoblox, returnCode, takeCode } from "@/game/AccountLinks.ts";
import { type CommandAck, recordAck } from "@/game/Acks.ts";
import { donatorSince, recordDonator } from "@/game/Donators.ts";
import { forceLink, verifyWithCode } from "@/game/LinkRewards.ts";
import { deliverOwed, isOwed, settleVerified } from "@/game/OwedVerified.ts";
import { db } from "@/util/Database.ts";

const ROBLOX_ID = -77;
const CODE = "BCDF-GHJK";
const OFFLINE = "You must be online in game to verify.";
const guild = {
	roles: { cache: { find: () => undefined }, create: async () => undefined },
	members: { fetch: async () => null, me: null },
} as unknown as Guild;

const realFetch = globalThis.fetch;
const probe = Config.probe as { windowMs: number };
const realWindow = probe.windowMs;
const realKeys = { ROBLOX_API_KEY: process.env.ROBLOX_API_KEY, KAFKA_TOKEN: process.env.KAFKA_TOKEN };

// each outcome answers the published command as one server would
function servers(...outcomes: CommandAck["outcome"][]) {
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (String(url).includes(":publishMessage")) {
			const { id } = JSON.parse(JSON.parse(init?.body as string).message);
			for (const [i, outcome] of outcomes.entries()) recordAck(id, { outcome, jobId: `job${i}`, roster: [] });
		}
		return new Response("{}");
	}) as typeof fetch;
}

const unlink = () => {
	db.query("DELETE FROM roblox_links WHERE robloxId = ?").run(ROBLOX_ID);
	db.query("DELETE FROM donators WHERE robloxId = ?").run(ROBLOX_ID);
	settleVerified(ROBLOX_ID);
};

beforeEach(() => {
	unlink();
	probe.windowMs = 20;
	process.env.ROBLOX_API_KEY = "key";
	returnCode(CODE, { robloxId: ROBLOX_ID, expiresAt: Date.now() + 60_000 });
});
afterEach(() => {
	unlink();
	takeCode(CODE);
	globalThis.fetch = realFetch;
	probe.windowMs = realWindow;
	for (const [key, value] of Object.entries(realKeys)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

test("no server having the player refuses the link and keeps the code", async () => {
	for (const outcomes of [[], ["Nothing", "Nothing"], ["Unsupported"], ["Fail"]] as CommandAck["outcome"][][]) {
		servers(...outcomes);
		await expect(verifyWithCode(guild, "1", CODE)).rejects.toThrow(OFFLINE);
		expect(linkByRoblox(ROBLOX_ID)).toBeUndefined();
	}
	expect(takeCode(CODE)?.robloxId).toBe(ROBLOX_ID);
});

test("a refusal leaves an earlier link alone", async () => {
	linkAccount("2", ROBLOX_ID);
	servers("Nothing");
	await expect(verifyWithCode(guild, "1", CODE)).rejects.toThrow(OFFLINE);
	expect(linkByRoblox(ROBLOX_ID)?.discordId).toBe("2");
});

test("a server granting the achievement links the account and uses up the code", async () => {
	servers("Nothing", "Success");
	expect(await verifyWithCode(guild, "1", CODE)).toContain("**Linked**");
	expect(linkByRoblox(ROBLOX_ID)?.discordId).toBe("1");
	expect(takeCode(CODE)).toBeUndefined();
});

test("a forced link of a player in game owes nothing", async () => {
	servers("Success");
	expect(await forceLink(guild, "1", ROBLOX_ID)).toBe(true);
	expect(isOwed(ROBLOX_ID)).toBe(false);
});

test("linking an account that has donated gives the donator role, and only then", async () => {
	const added: string[] = [];
	const member = { roles: { add: async (id: string) => added.push(id) } };
	const withMember = { ...guild, members: { fetch: async () => member } } as unknown as Guild;
	servers("Success");

	await forceLink(withMember, "1", ROBLOX_ID);
	expect(added).not.toContain(Config.discord.donatorRoleId);

	expect(recordDonator(ROBLOX_ID, 1)).toBe(true);
	expect(recordDonator(ROBLOX_ID, 2)).toBe(false);
	expect(donatorSince(ROBLOX_ID)).toBe(1);
	await forceLink(withMember, "1", ROBLOX_ID);
	expect(added).toContain(Config.discord.donatorRoleId);
});

test("a forced link of an offline player is owed VERIFIED until a server confirms it", async () => {
	servers("Nothing");
	expect(await forceLink(guild, "1", ROBLOX_ID)).toBe(false);
	expect(linkByRoblox(ROBLOX_ID)?.discordId).toBe("1");

	await deliverOwed(ROBLOX_ID, [0, 0]);
	expect(isOwed(ROBLOX_ID)).toBe(true);

	// still loading on the first attempt
	const delivered = deliverOwed(ROBLOX_ID, [0, 50]);
	await Bun.sleep(40);
	servers("Success");
	await delivered;
	expect(isOwed(ROBLOX_ID)).toBe(false);
});

test("a command that can't be sent leaves it owed", async () => {
	globalThis.fetch = (async () => {
		throw new Error("Unable to connect");
	}) as unknown as typeof fetch;
	expect(await forceLink(guild, "1", ROBLOX_ID)).toBe(false);
	expect(isOwed(ROBLOX_ID)).toBe(true);
});

test("a rejoin replaces the delivery before it, and an unlinked account is owed nothing", async () => {
	servers("Nothing");
	await forceLink(guild, "1", ROBLOX_ID);
	servers("Success");
	const first = deliverOwed(ROBLOX_ID, [10]);
	const second = deliverOwed(ROBLOX_ID, [60]);
	await first;
	expect(isOwed(ROBLOX_ID)).toBe(true);
	await second;
	expect(isOwed(ROBLOX_ID)).toBe(false);

	servers("Nothing");
	await forceLink(guild, "1", ROBLOX_ID);
	db.query("DELETE FROM roblox_links WHERE robloxId = ?").run(ROBLOX_ID);
	await deliverOwed(ROBLOX_ID, [0]);
	expect(isOwed(ROBLOX_ID)).toBe(false);
});
