import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Config } from "@/Config.ts";
import {
	getBlockGrants,
	getPlayerBan,
	getStorageGrant,
	grantAtLeast,
	grantBlock,
	setPlayerBan,
} from "@/game/Grants.ts";
import { UserError } from "@/util/Errors.ts";

type Call = { url: string; method: string; auth: string | null; body: unknown };

const realFetch = globalThis.fetch;
let calls: Call[] = [];

// a string body is sent as plain text, the way Elysia answers a route that isn't mounted
function respond(status: number, body: unknown) {
	globalThis.fetch = (async (url: string, init: RequestInit) => {
		calls.push({
			url,
			method: init.method ?? "GET",
			auth: new Headers(init.headers).get("authorization"),
			body: init.body ? JSON.parse(init.body as string) : undefined,
		});
		return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
	}) as typeof fetch;
}

describe("grants go straight to the database", () => {
	beforeEach(() => {
		calls = [];
		process.env.BACKEND_TOKEN = "tok";
	});
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	test("a grant is a PUT of the limit, authorised with BACKEND_TOKEN", async () => {
		respond(200, { playerID: "1", blocks: { luacircuit: 1 } });
		expect(await grantBlock(1, "luacircuit", 1)).toEqual({ luacircuit: 1 });
		expect(calls).toEqual([
			{
				url: `${Config.backend.baseUrl}/bot/player/1/blocks/luacircuit`,
				method: "PUT",
				auth: "Bearer tok",
				body: { limit: 1 },
			},
		]);
	});

	test("no limit is a DELETE, so a revoked block leaves no key", async () => {
		respond(200, { playerID: "1", blocks: {} });
		expect(await grantBlock(1, "luacircuit")).toEqual({});
		expect(calls[0]?.method).toBe("DELETE");
		expect(calls[0]?.body).toBeUndefined();
	});

	test("listing reads the player's grants", async () => {
		respond(200, { playerID: "7", blocks: { motorblock: 50 } });
		expect(await getBlockGrants(7)).toEqual({ motorblock: 50 });
		expect(calls[0]?.url).toBe(`${Config.backend.baseUrl}/bot/player/7/blocks`);
	});

	test("every failure reaches the moderator as a UserError", async () => {
		for (const [status, body, says] of [
			[401, { error: "Incorrect token" }, "BACKEND_TOKEN"],
			[404, "NOT_FOUND", "no bot API"],
			[422, {}, "malformed"],
			[500, { error: "Stored data for player 1 is not valid JSON" }, "not valid JSON"],
			[200, { error: "Using placeholder token" }, "placeholder"],
		] as const) {
			respond(status, body);
			const err = await grantBlock(1, "luacircuit", 1).catch((e: unknown) => e);
			expect(err).toBeInstanceOf(UserError);
			expect((err as Error).message).toContain(says);
		}
	});

	test("an unreachable database is a UserError too", async () => {
		globalThis.fetch = (async () => {
			throw new Error("Unable to connect");
		}) as unknown as typeof fetch;
		const err = await getBlockGrants(1).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(UserError);
		expect((err as Error).message).toContain("Could not reach the database");
	});

	test("grantAtLeast raises a missing or 0 limit to 1", async () => {
		for (const blocks of [{}, { luacircuit: 0 }]) {
			calls = [];
			respond(200, { playerID: "1", blocks });
			await grantAtLeast(1, "luacircuit", 1);
			expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
			expect(calls[1]?.body).toEqual({ limit: 1 });
		}
	});

	test("a player who has never saved has no grants, and grantAtLeast creates their row", async () => {
		const missing = { error: "Not found", err_type: "NOT_FOUND" };
		respond(404, missing);
		expect(await getBlockGrants(1)).toEqual({});
		expect(await getStorageGrant(1)).toBe(0);

		// the GET finds no row, then the PUT creates it
		calls = [];
		respond(404, missing);
		const notFound = globalThis.fetch;
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			const res = await notFound(url, init);
			respond(200, { playerID: "1", blocks: { luacircuit: 1 } });
			return res;
		}) as typeof fetch;
		expect(await grantAtLeast(1, "luacircuit", 1)).toEqual({ luacircuit: 1 });
		expect(calls.map((c) => c.method)).toEqual(["GET", "PUT"]);
	});

	test("removing a grant from a player who has never saved says so", async () => {
		respond(404, { error: "Not found", err_type: "NOT_FOUND" });
		const err = await grantBlock(1, "luacircuit").catch((e: unknown) => e);
		expect(err).toBeInstanceOf(UserError);
		expect((err as Error).message).toContain("no saved data");
	});

	test("grantAtLeast leaves a limit of 1 or more alone", async () => {
		for (const limit of [1, 2, 5]) {
			calls = [];
			respond(200, { playerID: "1", blocks: { luacircuit: limit } });
			expect(await grantAtLeast(1, "luacircuit", 1)).toEqual({ luacircuit: limit });
			expect(calls.map((c) => c.method)).toEqual(["GET"]);
		}
	});
});

describe("bans go to the player's row", () => {
	beforeEach(() => {
		calls = [];
		process.env.BACKEND_TOKEN = "tok";
	});
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	test("a soft ban is a PUT of the whole ban", async () => {
		const ban = { reason: "griefing", until: 1_900_000_000_000, soft: true };
		respond(200, { playerID: "3", ban });
		expect(await setPlayerBan(3, ban)).toEqual(ban);
		expect(calls[0]).toEqual({
			url: `${Config.backend.baseUrl}/bot/player/3/ban`,
			method: "PUT",
			auth: "Bearer tok",
			body: ban,
		});
	});

	test("lifting is a DELETE", async () => {
		respond(200, { playerID: "3", ban: false });
		expect(await setPlayerBan(3, false)).toBe(false);
		expect(calls[0]?.method).toBe("DELETE");
	});

	test("a player with no row has no ban", async () => {
		respond(404, { error: "Player not found", err_type: "NOT_FOUND" });
		expect(await getPlayerBan(3)).toBe(false);
	});
});
