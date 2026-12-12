import { Config } from "@/Config.ts";
import type { ServerKind } from "@/game/Acks.ts";
import type { LagScore, UploadedPlot } from "@/game/builds/BuildsUpload.ts";
import { dropBuilds, expectBuilds, heldBuilds, type ServerBuilds, waitBuilds } from "@/game/builds/BuildUploads.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";

export type LagMachine = LagScore & { plot: UploadedPlot };

/** A plot from a game before scoring, or a saved slot that could not be read */
const UNSCORED: LagScore = { score: 0, kind: "", count: 0, kinds: 0 };

/** One server's answer to a builds scan: every built plot scored, worst first; `plots` is undefined if no upload came */
export type ScannedServer = { jobId: string; kind?: ServerKind; plots?: LagMachine[] };

/**
 * Asks every server, or only `target`, for its builds, as /builds does, and scores each plot. `skip` drops a server
 * before its upload is awaited; `answered` is how many servers said yes, past the upload cap included
 */
export async function scanBuilds(
	target?: string,
	skip: (kind?: ServerKind) => boolean = () => false,
): Promise<{ servers: ScannedServer[]; answered: number }> {
	const command = createCommand("builds", undefined, target);
	expectBuilds(command.id);
	try {
		const acks = (await publishAndCollect(command)).filter((a) => a.outcome === "Success");
		// past the cap every other upload was refused, so servers already holding one come first
		const held = heldBuilds(command.id);
		const chosen = acks
			.filter((a) => !skip(a.kind))
			.sort((a, b) => Number(held.has(b.jobId)) - Number(held.has(a.jobId)))
			.slice(0, Config.builds.maxServers);
		const uploads: Map<string, ServerBuilds> =
			chosen.length > 0
				? await waitBuilds(
						command.id,
						chosen.map((a) => a.jobId),
						Config.builds.uploadWaitMs,
					)
				: new Map();
		const servers = acks.map((ack): ScannedServer => {
			const upload = uploads.get(ack.jobId);
			const plots = upload?.plots
				.filter((plot) => plot.blocks.length > 0)
				.map((plot) => ({ plot, ...(plot.lag ?? UNSCORED) }))
				.sort((a, b) => b.score - a.score);
			return { jobId: ack.jobId, kind: ack.kind, plots };
		});
		return { servers, answered: acks.length };
	} finally {
		dropBuilds(command.id);
	}
}

/** One public server's builds scoring at least the threshold, worst first, and the server's kind */
export async function findLagMachines(jobId: string): Promise<{ kind?: ServerKind; machines: LagMachine[] }> {
	const { servers } = await scanBuilds(jobId, (kind) => kind !== undefined && kind !== "public");
	const server = servers.find((s) => s.jobId === jobId);
	const machines = (server?.plots ?? []).filter((m) => m.score >= Config.alerts.lagMachine.minScore);
	return { kind: server?.kind, machines };
}
