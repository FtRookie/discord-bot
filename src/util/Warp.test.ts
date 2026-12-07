import { afterEach, describe, expect, test } from "bun:test";
import { Config } from "@/Config.ts";
import { readCapped, WarpTooLarge, WarpUnavailable, warpFetch } from "@/util/Warp.ts";

const realPort = Config.warp.port;
afterEach(() => {
	Config.warp.port = realPort;
});

describe("warpFetch", () => {
	test("sends the request to the proxy, never straight to the target", async () => {
		// an http:// target reaches an HTTP proxy as an absolute-form request, so the stand-in sees the full URL
		const seen: string[] = [];
		const proxy = Bun.serve({
			port: 0,
			fetch: (req) => {
				seen.push(req.url);
				return new Response("via proxy");
			},
		});
		Config.warp.port = proxy.port as number;
		try {
			const res = await warpFetch(new URL("http://pix.test/cat.png"));
			expect(await res.text()).toBe("via proxy");
			expect(seen).toEqual(["http://pix.test/cat.png"]);
		} finally {
			proxy.stop(true);
		}
	});

	test("a proxy that isn't listening is WarpUnavailable, not the link's fault", async () => {
		const closed = Bun.serve({ port: 0, fetch: () => new Response() });
		Config.warp.port = closed.port as number;
		closed.stop(true);
		await expect(warpFetch(new URL("http://pix.test/"))).rejects.toBeInstanceOf(WarpUnavailable);
	});
});

describe("readCapped", () => {
	test("returns a body within the cap", async () => {
		expect((await readCapped(new Response("12345"), 5)).toString()).toBe("12345");
	});

	test("stops a body that runs past the cap", async () => {
		await expect(readCapped(new Response("123456"), 5)).rejects.toBeInstanceOf(WarpTooLarge);
	});
});
