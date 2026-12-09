import { assetImages } from "@/game/builds/AssetImages.ts";
import type { RenderReply, RenderRequest } from "@/game/builds/BuildRenderWorker.ts";
import type { UploadedPlot } from "@/game/builds/BuildsUpload.ts";

/** Renders one plot to a PNG on a worker thread, fetching its texture images first */
export async function renderPlot(plot: UploadedPlot, signal: AbortSignal): Promise<RenderReply> {
	const images = await assetImages([plot], signal);
	return renderOffThread({ plots: [plot], images }, signal);
}

function renderOffThread(request: RenderRequest, signal: AbortSignal): Promise<RenderReply> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason);
			return;
		}

		const worker = new Worker(new URL("./BuildRenderWorker.ts", import.meta.url).href);
		const onAbort = () => {
			worker.terminate();
			reject(signal.reason);
		};
		signal.addEventListener("abort", onAbort, { once: true });
		const finish = (reply: RenderReply) => {
			signal.removeEventListener("abort", onAbort);
			worker.terminate();
			resolve(reply);
		};
		worker.onmessage = (event: MessageEvent<RenderReply>) => finish(event.data);
		worker.onerror = (event) => finish({ error: event.message });
		worker.postMessage(request);
	});
}
