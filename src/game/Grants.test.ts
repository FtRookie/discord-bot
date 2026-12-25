import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Config } from "@/Config.ts";
import { getBlockGrants, getPlayerBan, getStorageGrant, grantBlock, setPlayerBan } from "@/game/Grants.ts";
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
				url: `${Config.backend.urls[0]}/bot/player/1/blocks/luacircuit`,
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
		expect(calls[0]?.url).toBe(`${Config.backend.urls[0]}/bot/player/7/blocks`);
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

	test("an unreachable or 5xx first database passes to the next; any other answer is final", async () => {
		const [first, second] = Config.backend.urls;
		const route = (firstAnswer: () => Response) => {
			calls = [];
			globalThis.fetch = (async (url: string) => {
				calls.push({ url, method: "GET", auth: null, body: undefined });
				if (url.startsWith(`${first}/`)) return firstAnswer();
				return new Response(JSON.stringify({ playerID: "1", blocks: { luacircuit: 2 } }), { status: 200 });
			}) as unknown as typeof fetch;
		};

		route(() => {
			throw new Error("Unable to connect");
		});
		expect(await getBlockGrants(1)).toEqual({ luacircuit: 2 });
		expect(calls.map((c) => c.url.startsWith(`${second}/`))).toEqual([false, true]);

		route(() => new Response("bad gateway", { status: 502 }));
		expect(await getBlockGrants(1)).toEqual({ luacircuit: 2 });
		expect(calls).toHaveLength(2);

		route(() => new Response("NOT_FOUND", { status: 404 }));
		expect(await getBlockGrants(1)).toEqual({ luacircuit: 2 });
		expect(calls).toHaveLength(2);

		route(() => new Response(JSON.stringify({ err_type: "NOT_FOUND" }), { status: 404 }));
		expect(await getBlockGrants(1)).toEqual({});
		expect(calls).toHaveLength(1);
	});

	test("an unreachable database is a UserError too", async () => {
		globalThis.fetch = (async () => {
			throw new Error("Unable to connect");
		}) as unknown as typeof fetch;
		const err = await getBlockGrants(1).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(UserError);
		expect((err as Error).message).toContain("Could not reach the database");
	});

	test("a player who has never saved has no grants", async () => {
		const missing = { error: "Not found", err_type: "NOT_FOUND" };
		respond(404, missing);
		expect(await getBlockGrants(1)).toEqual({});
		expect(await getStorageGrant(1)).toBe(0);
	});

	test("removing a grant from a player who has never saved says so", async () => {
		respond(404, { error: "Not found", err_type: "NOT_FOUND" });
		const err = await grantBlock(1, "luacircuit").catch((e: unknown) => e);
		expect(err).toBeInstanceOf(UserError);
		expect((err as Error).message).toContain("no saved data");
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
			url: `${Config.backend.urls[0]}/bot/player/3/ban`,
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
