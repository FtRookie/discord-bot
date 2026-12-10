import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { textureBlockAsset } from "@/game/builds/AssetImages.ts";
import { renderPlots } from "@/game/builds/BuildRender.ts";
import { parseBuildsUpload, type SaveBlock } from "@/game/builds/BuildsUpload.ts";
import { dropBuilds, expectBuilds, heldBuilds, recordBuilds, waitBuilds } from "@/game/builds/BuildUploads.ts";

const origin = (z: number) => [359, -16383, z, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const block = (x: number, col?: string) => ({ id: "block", loc: [x, 1.5, 0, [0, 0, 0]], ...(col ? { col } : {}) });
const upload = (blocks: unknown[]) => ({ plots: [{ ownerId: 1, origin: origin(0), blocks }], truncated: 0 });

describe("builds uploads", () => {
	test("a malformed plot is refused with a reason, a malformed block only dropped", () => {
		expect(parseBuildsUpload({ plots: [{ ownerId: 1, origin: [1, 2], blocks: [] }] })).toBe("a plot is malformed");
		expect(parseBuildsUpload({ plots: [{ ownerId: 1, origin: origin(0) }] })).toBe("a plot has no block list");

		const parsed = parseBuildsUpload(
			upload([block(0), { id: "block", loc: [0, 0, 0] }, block(Number.NaN), { ...block(2), col: "<script>" }]),
		);
		if (typeof parsed === "string") throw new Error(parsed);
		expect(parsed.plots[0]?.blocks).toHaveLength(1);
	});

	test("renders a PNG, and names the blocks it has no model for", () => {
		const parsed = parseBuildsUpload(upload([block(0, "ff0000ff"), { ...block(4), id: "nosuchblock" }]));
		if (typeof parsed === "string") throw new Error(parsed);
		const { png, stats } = renderPlots(parsed.plots);
		expect([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
		expect(stats).toEqual({ blocks: 1, unknown: ["nosuchblock"], offPlot: false });
	}, 60_000); // a whole plot of ground is drawn even for one block

	test("a build driven or flown off its plot is drawn without it", () => {
		for (const loc of [
			[2000, 3, 0],
			[0, 500, 0],
		]) {
			const parsed = parseBuildsUpload(upload([{ ...block(0), loc: [...loc, [0, 0, 0]] }]));
			if (typeof parsed === "string") throw new Error(parsed);
			expect(renderPlots(parsed.plots).stats.offPlot).toBe(true);
		}
	});

	test("a texture block names its image, the default when unset, and none for an id the game can't show", () => {
		const tb = (assetid?: unknown) => ({
			id: "textureblock",
			loc: [0, 1, 0, [0, 0, 0]] as SaveBlock["loc"],
			...(assetid === undefined ? {} : { config: { assetid: { type: "string", config: assetid } } }),
		});
		expect(textureBlockAsset(tb())).toBe("8508980527");
		expect(textureBlockAsset(tb(" 123 "))).toBe("123");
		expect(textureBlockAsset(tb(456))).toBe("456");
		expect(textureBlockAsset(tb("rbxassetid://123"))).toBeUndefined();
		expect(textureBlockAsset({ ...tb("123"), id: "block" })).toBeUndefined();
	});

	test("a texture block is drawn with its fetched image", () => {
		const parsed = parseBuildsUpload(
			upload([{ id: "textureblock", loc: [0, 1, 0, [0, 0, 0]], config: { assetid: { config: "42" } } }]),
		);
		if (typeof parsed === "string") throw new Error(parsed);
		const red = {
			w: 2,
			h: 2,
			rgba: new Uint8Array(16).fill(255).map((v, i) => (i % 4 === 1 || i % 4 === 2 ? 0 : v)),
		};
		const bare = renderPlots(parsed.plots).png;
		const pictured = renderPlots(parsed.plots, new Map([["42", red]])).png;
		expect(Buffer.from(pictured).equals(Buffer.from(bare))).toBe(false);
	}, 120_000);

	test("land only for an expected command, gzipped or not, and release the waiter", async () => {
		const body = new TextEncoder().encode(JSON.stringify(upload([block(0)])));
		expect(recordBuilds("nope", "job", 1, 1, body, null).status).toBe(409);

		expectBuilds("cmd");
		const waiting = waitBuilds("cmd", ["a", "b"], 5_000);
		expect(recordBuilds("cmd", "a", 1, 1, body, null).status).toBe(204);
		expect(recordBuilds("cmd", "b", 1, 1, gzipSync(body), "gzip").status).toBe(204);
		const received = await waiting;
		expect([...received.keys()].sort()).toEqual(["a", "b"]);

		expect(recordBuilds("cmd", "a", 1, 1, new TextEncoder().encode("{"), null).status).toBe(422);
		expect(recordBuilds("cmd", "a", 2, 1, body, null).status).toBe(422);
		dropBuilds("cmd");
		expect(recordBuilds("cmd", "a", 1, 1, body, null).status).toBe(409);
	});

	test("a server's posts are waited for together and put back into whole plots", async () => {
		const post = (blocks: unknown[], truncated = 0) =>
			new TextEncoder().encode(JSON.stringify({ ...upload(blocks), truncated }));
		expectBuilds("split");
		let done = false;
		const waiting = waitBuilds("split", ["a"], 5_000).then((r) => {
			done = true;
			return r;
		});
		expect(recordBuilds("split", "a", 2, 2, post([block(4)], 7), null).status).toBe(204);
		await Bun.sleep(10);
		expect(done).toBe(false);
		expect(recordBuilds("split", "a", 1, 2, post([block(0), block(2)]), null).status).toBe(204);

		const merged = (await waiting).get("a");
		expect(merged?.plots).toHaveLength(1);
		expect(merged?.plots[0]?.blocks.map((b) => b.loc[0])).toEqual([0, 2, 4]);
		expect(merged?.truncated).toBe(7);
		expect(merged?.missing).toBe(0);
		dropBuilds("split");
	});

	test("one owner's plots in one post stay apart, named or not, so two saved slots never add up", async () => {
		const slot = (x: number) => ({ ownerId: 1, origin: origin(0), blocks: [block(x)] });
		const body = new TextEncoder().encode(JSON.stringify({ plots: [slot(0), slot(2)], truncated: 0 }));
		expectBuilds("slots");
		expect(recordBuilds("slots", "a", 1, 1, body, null).status).toBe(204);
		const merged = (await waitBuilds("slots", ["a"], 50)).get("a");
		expect(merged?.plots.map((p) => p.blocks.length)).toEqual([1, 1]);
		dropBuilds("slots");
	});

	test("once servers are chosen, only their uploads are kept or taken", async () => {
		const body = new TextEncoder().encode(JSON.stringify(upload([block(0)])));
		expectBuilds("chosen");
		expect(recordBuilds("chosen", "early", 1, 1, body, null).status).toBe(204); // landed before its ack
		expect(recordBuilds("chosen", "unchosen", 1, 1, body, null).status).toBe(204);
		expect([...heldBuilds("chosen")].sort()).toEqual(["early", "unchosen"]);

		const waiting = waitBuilds("chosen", ["early", "late"], 5_000);
		expect(recordBuilds("chosen", "other", 1, 1, body, null).status).toBe(429);
		expect(recordBuilds("chosen", "late", 1, 1, body, null).status).toBe(204);
		expect([...(await waiting).keys()].sort()).toEqual(["early", "late"]);
		dropBuilds("chosen");
	});

	test("a server with a post that never came is handed back as partial", async () => {
		expectBuilds("lost");
		const body = new TextEncoder().encode(JSON.stringify(upload([block(0)])));
		expect(recordBuilds("lost", "a", 1, 3, body, null).status).toBe(204);
		const merged = (await waitBuilds("lost", ["a"], 50)).get("a");
		expect(merged?.missing).toBe(2);
		dropBuilds("lost");
	});
});
