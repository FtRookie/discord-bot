import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { NearestFirst, ParseBuildsUpload, RenderPlots, type UploadedPlot } from "./BuildRender.ts";
import { DropBuilds, ExpectBuilds, RecordBuilds, WaitBuilds } from "./BuildUploads.ts";

const origin = (z: number) => [359, -16383, z, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const block = (x: number, col?: string) => ({ id: "block", loc: [x, 1.5, 0, [0, 0, 0]], ...(col ? { col } : {}) });
const upload = (blocks: unknown[]) => ({ plots: [{ ownerId: 1, origin: origin(0), blocks }], truncated: 0 });

describe("builds uploads", () => {
	test("a malformed plot is refused with a reason, a malformed block only dropped", () => {
		expect(ParseBuildsUpload({ plots: [{ ownerId: 1, origin: [1, 2], blocks: [] }] })).toBe("a plot is malformed");
		expect(ParseBuildsUpload({ plots: [{ ownerId: 1, origin: origin(0) }] })).toBe("a plot has no block list");

		const parsed = ParseBuildsUpload(
			upload([block(0), { id: "block", loc: [0, 0, 0] }, block(Number.NaN), { ...block(2), col: "<script>" }]),
		);
		if (typeof parsed === "string") throw new Error(parsed);
		expect(parsed.plots[0]?.blocks).toHaveLength(1);
	});

	test("plots are listed nearest the camera first", () => {
		const plots = [0, -147, 147].map((z, i) => ({ ownerId: i, origin: origin(z), blocks: [] }) as UploadedPlot);
		expect(NearestFirst(plots).map((p) => p.ownerId)).toEqual([2, 0, 1]);
	});

	test("renders a PNG, and names the blocks it has no model for", () => {
		const parsed = ParseBuildsUpload(upload([block(0, "ff0000ff"), { ...block(4), id: "nosuchblock" }]));
		if (typeof parsed === "string") throw new Error(parsed);
		const { png, stats } = RenderPlots(parsed.plots);
		expect([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
		expect(stats).toEqual({ blocks: 1, unknown: ["nosuchblock"] });
	}, 60_000); // a whole plot of ground is drawn even for one block

	test("land only for an expected command, gzipped or not, and release the waiter", async () => {
		const body = new TextEncoder().encode(JSON.stringify(upload([block(0)])));
		expect(RecordBuilds("nope", "job", 1, 1, body, null).status).toBe(409);

		ExpectBuilds("cmd");
		const waiting = WaitBuilds("cmd", ["a", "b"], 5_000);
		expect(RecordBuilds("cmd", "a", 1, 1, body, null).status).toBe(204);
		expect(RecordBuilds("cmd", "b", 1, 1, gzipSync(body), "gzip").status).toBe(204);
		const received = await waiting;
		expect([...received.keys()].sort()).toEqual(["a", "b"]);

		expect(RecordBuilds("cmd", "c", 1, 1, new TextEncoder().encode("{"), null).status).toBe(422);
		expect(RecordBuilds("cmd", "c", 2, 1, body, null).status).toBe(422);
		DropBuilds("cmd");
		expect(RecordBuilds("cmd", "a", 1, 1, body, null).status).toBe(409);
	});

	test("a server's posts are waited for together and put back into whole plots", async () => {
		const post = (blocks: unknown[], truncated = 0) =>
			new TextEncoder().encode(JSON.stringify({ ...upload(blocks), truncated }));
		ExpectBuilds("split");
		let done = false;
		const waiting = WaitBuilds("split", ["a"], 5_000).then((r) => {
			done = true;
			return r;
		});
		expect(RecordBuilds("split", "a", 2, 2, post([block(4)], 7), null).status).toBe(204);
		await Bun.sleep(10);
		expect(done).toBe(false);
		expect(RecordBuilds("split", "a", 1, 2, post([block(0), block(2)]), null).status).toBe(204);

		const merged = (await waiting).get("a");
		expect(merged?.plots).toHaveLength(1);
		expect(merged?.plots[0]?.blocks.map((b) => b.loc[0])).toEqual([0, 2, 4]);
		expect(merged?.truncated).toBe(7);
		expect(merged?.missing).toBe(0);
		DropBuilds("split");
	});

	test("a server with a post that never came is handed back as partial", async () => {
		ExpectBuilds("lost");
		const body = new TextEncoder().encode(JSON.stringify(upload([block(0)])));
		expect(RecordBuilds("lost", "a", 1, 3, body, null).status).toBe(204);
		const merged = (await WaitBuilds("lost", ["a"], 50)).get("a");
		expect(merged?.missing).toBe(2);
		DropBuilds("lost");
	});
});
