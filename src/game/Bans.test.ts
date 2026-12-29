import { afterEach, beforeEach, expect, test } from "bun:test";
import { Config } from "@/Config.ts";
import { linkAccount } from "@/game/AccountLinks.ts";
import { type CommandAck, recordAck } from "@/game/Acks.ts";
import { banPlayer } from "@/game/Bans.ts";
import { db } from "@/util/Database.ts";

const MODERATOR = "384696699576123393"; // Samlovebutter in Permissions.ts
const ROBLOX_ID = -78;

const realFetch = globalThis.fetch;
const probe = Config.probe as { windowMs: number };
const realWindow = probe.windowMs;
const realKeys = { ROBLOX_API_KEY: process.env.ROBLOX_API_KEY, KAFKA_TOKEN: process.env.KAFKA_TOKEN };

let restricted: string[] = [];
/** Every server answers the command with this; a write to the ban list is noted and refused */
function servers(ack: Pick<CommandAck, "outcome" | "response">) {
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		if (String(url).includes(":publishMessage")) {
			const { id } = JSON.parse(JSON.parse(init?.body as string).message);
			recordAck(id, { ...ack, jobId: "job", roster: [] });
			return new Response("{}");
		}
		if (init?.method === "PATCH") restricted.push(String(url));
		return new Response("{}", { status: 400 });
	}) as unknown as typeof fetch;
}

const ban = (id: number, soft = false) =>
	banPlayer({ user: { id, name: "Someone", displayName: "Someone" }, soft, audit: "test" });

beforeEach(() => {
	restricted = [];
	probe.windowMs = 20;
	process.env.ROBLOX_API_KEY = "test";
	delete process.env.KAFKA_TOKEN;
	servers({ outcome: "Nothing" });
});
afterEach(() => {
	globalThis.fetch = realFetch;
	probe.windowMs = realWindow;
	for (const [key, value] of Object.entries(realKeys)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	db.query(`DELETE FROM roblox_links WHERE robloxId = ?`).run(ROBLOX_ID);
});

test("a trusted account can't be banned, softly or not", async () => {
	const trusted = Config.detect.trusted[0] as number;
	await expect(ban(trusted)).rejects.toThrow("is staff");
	await expect(ban(trusted, true)).rejects.toThrow("is staff");
	expect(restricted).toEqual([]);
});

test("nor can an account linked to a moderator", async () => {
	linkAccount(MODERATOR, ROBLOX_ID);
	await expect(ban(ROBLOX_ID)).rejects.toThrow("is staff");
	expect(restricted).toEqual([]);
});

test("nor one the game says is staff", async () => {
	servers({ outcome: "Refused", response: "staff" });
	await expect(ban(ROBLOX_ID)).rejects.toThrow("is staff");
	expect(restricted).toEqual([]);
});

test("anyone else reaches the ban list", async () => {
	await ban(ROBLOX_ID).catch(() => {});
	expect(restricted.length).toBeGreaterThan(0);
});
