// a thumbnail of an Image asset is the image itself, fit to the size asked for; a render samples about a pixel per
// stud, so 150×150 is plenty

import type { Texture } from "@/game/builds/BuildRender.ts";
import type { SaveBlock, UploadedPlot } from "@/game/builds/BuildsUpload.ts";
import { Image } from "@/util/Image.ts";

const TEXTURE_BLOCK_DEFAULT = "8508980527"; // TextureBlock.ts assetid's config

/** A config value as a save stores it, { type, config }; a wired input has no usable one */
export const configValue = (block: SaveBlock, key: string): unknown => block.config?.[key]?.config;

/** The image a texture block shows, or undefined for any other block or an id the game could not show either */
export function textureBlockAsset(block: SaveBlock): string | undefined {
	if (block.id !== "textureblock") return undefined;
	const raw = configValue(block, "assetid") ?? TEXTURE_BLOCK_DEFAULT;
	const id = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
	return /^\d{1,20}$/.test(id) ? id : undefined;
}

const THUMBNAILS = "https://thumbnails.roblox.com/v1/assets";
const MAX_PER_RENDER = 50; // the rest are drawn bare
const MAX_CACHED = 200; // at ~90 KB each decoded

// null: Roblox has no picture for it (moderated, not an image); a failed fetch is not remembered
const cache = new Map<string, Texture | null>();

function remember(id: string, tex: Texture | null): void {
	cache.delete(id);
	cache.set(id, tex);
	if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
}

async function download(url: string, signal: AbortSignal): Promise<Texture | null> {
	const at = new URL(url);
	if (at.protocol !== "https:" || !at.hostname.endsWith(".rbxcdn.com")) return null;
	const res = await fetch(at, { signal });
	if (!res.ok) throw new Error(`thumbnail ${res.status}`);
	const png = Buffer.from(await res.arrayBuffer());
	try {
		return Image.decodePng(png);
	} catch {
		return null; // a PNG kind the decoder does not read, which another try would not change
	}
}

/** Every texture block's picture on `plots` that could be had, by asset id */
export async function assetImages(plots: UploadedPlot[], signal: AbortSignal): Promise<Map<string, Texture>> {
	const wanted = new Set<string>();
	for (const plot of plots)
		for (const block of plot.blocks) {
			const id = textureBlockAsset(block);
			if (id && wanted.size < MAX_PER_RENDER) wanted.add(id);
		}

	const missing = [...wanted].filter((id) => !cache.has(id));
	if (missing.length > 0) {
		const timed = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
		try {
			const query = new URLSearchParams({ assetIds: missing.join(","), size: "150x150", format: "Png" });
			const res = await fetch(`${THUMBNAILS}?${query}`, { signal: timed });
			if (!res.ok) throw new Error(`thumbnails ${res.status}`);
			const { data } = (await res.json()) as { data: { targetId: number; state: string; imageUrl?: string }[] };
			await Promise.all(
				data.map(async ({ targetId, state, imageUrl }) => {
					const id = String(targetId);
					// Pending is asked again next time; Blocked, Error and the like never resolve
					if (state === "Pending") return;
					if (state !== "Completed" || !imageUrl) return remember(id, null);
					const tex = await download(imageUrl, timed).catch((err: unknown) => {
						console.warn(`[builds] texture ${id}:`, err);
						return undefined;
					});
					if (tex !== undefined) remember(id, tex);
				}),
			);
		} catch (err) {
			if (signal.aborted) throw err;
			console.warn("[builds] texture block images unavailable:", err);
		}
	}

	const images = new Map<string, Texture>();
	for (const id of wanted) {
		const tex = cache.get(id);
		if (tex) images.set(id, tex);
	}
	return images;
}
