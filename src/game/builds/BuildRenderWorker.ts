// RenderPlots on its own thread: a picture takes seconds of solid CPU, which on the main thread would stall the
// gateway heartbeat and every other command for as long.

import { RenderPlots, type RenderStats, type UploadedPlot } from "./BuildRender.ts";

declare const self: Worker;

export type RenderRequest = { plots: UploadedPlot[] };
export type RenderReply = { png: Uint8Array; stats: RenderStats } | { error: string };

self.onmessage = (event: MessageEvent<RenderRequest>) => {
	let reply: RenderReply;
	try {
		reply = RenderPlots(event.data.plots);
	} catch (err) {
		reply = { error: err instanceof Error ? err.message : String(err) };
	}
	postMessage(reply);
};
