import { Config } from "@/Config.ts";

/** WARP's local proxy is down: an operator problem, not the user's link */
export class WarpUnavailable extends Error {}

/** Response body ran past the caller's cap */
export class WarpTooLarge extends Error {}

/** Fetches through WARP's local proxy, which refuses loopback and private targets (502); no direct fallback. */
export async function warpFetch(url: URL, init: RequestInit = {}): Promise<Response> {
	try {
		return await fetch(url, { ...init, proxy: `http://${Config.warp.host}:${Config.warp.port}` });
	} catch (err) {
		// only the proxy is dialled, so a refused connection is WARP; Bun's code differs on Linux and Windows
		const code = (err as { code?: string }).code;
		if (code === "ConnectionRefused" || code === "ECONNREFUSED") {
			throw new WarpUnavailable(`WARP proxy unreachable at ${Config.warp.host}:${Config.warp.port}`);
		}
		throw err;
	}
}

/** Reads at most `cap` bytes, counted while streaming since Content-Length can lie. */
export async function readCapped(res: Response, cap: number): Promise<Buffer> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of res.body ?? []) {
		size += chunk.byteLength;
		if (size > cap) {
			await res.body?.cancel().catch(() => {});
			throw new WarpTooLarge(`Body passed ${cap} bytes`);
		}
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}
