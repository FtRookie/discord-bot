// a render takes seconds of CPU, which on the main thread would stall the gateway heartbeat and every command

import { type RenderStats, renderPlots, type Texture } from "@/game/builds/BuildRender.ts";
import type { UploadedPlot } from "@/game/builds/BuildsUpload.ts";

declare const self: Worker;

export type RenderRequest = { plots: UploadedPlot[]; images: Map<string, Texture> };
export type RenderReply = { png: Uint8Array; stats: RenderStats } | { error: string };

self.onmessage = (event: MessageEvent<RenderRequest>) => {
	let reply: RenderReply;
	try {
		reply = renderPlots(event.data.plots, event.data.images);
	} catch (err) {
		reply = { error: err instanceof Error ? err.message : String(err) };
	}
	postMessage(reply);
};
