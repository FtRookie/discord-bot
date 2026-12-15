import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Guild } from "discord.js";
import { Config } from "@/Config.ts";
import { linkAccount, linkByRoblox, returnCode, takeCode } from "@/game/AccountLinks.ts";
import { type CommandAck, recordAck } from "@/game/Acks.ts";
import { verifyWithCode } from "@/game/LinkRewards.ts";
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

const unlink = () => db.query("DELETE FROM roblox_links WHERE robloxId = ?").run(ROBLOX_ID);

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
