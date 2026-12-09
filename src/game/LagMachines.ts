import { Config } from "@/Config.ts";
import { kindCounts } from "@/game/builds/BlockKinds.ts";
import type { SaveBlock, UploadedPlot } from "@/game/builds/BuildsUpload.ts";
import { dropBuilds, expectBuilds, waitBuilds } from "@/game/builds/BuildUploads.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";

export type LagScore = { score: number; kind: string; count: number; kinds: number };
export type LagMachine = LagScore & { plot: UploadedPlot };

/** The heaviest kind's count times its weight, over how many kinds the build has; 0 when nothing is weighted */
export function lagScore(blocks: Pick<SaveBlock, "id">[]): LagScore {
	const counts = kindCounts(blocks);
	const weight = (id: string) => Config.alerts.lagMachine.weights[id] ?? 0;
	const [kind, count] = counts.reduce<[string, number]>(
		(best, entry) => (entry[1] * weight(entry[0]) > best[1] * weight(best[0]) ? entry : best),
		["", 0],
	);
	return { score: counts.length > 0 ? (count * weight(kind)) / counts.length : 0, kind, count, kinds: counts.length };
}

/** Asks one server for its builds, as /builds does, and returns those scoring at least the threshold, worst first */
export async function findLagMachines(jobId: string): Promise<LagMachine[]> {
	const command = createCommand("builds", undefined, jobId);
	expectBuilds(command.id);
	try {
		const acks = await publishAndCollect(command);
		if (!acks.some((a) => a.jobId === jobId && a.outcome === "Success")) return [];
		const upload = (await waitBuilds(command.id, [jobId], Config.builds.uploadWaitMs)).get(jobId);
		return (upload?.plots ?? [])
			.map((plot) => ({ plot, ...lagScore(plot.blocks) }))
			.filter((m) => m.score >= Config.alerts.lagMachine.minScore)
			.sort((a, b) => b.score - a.score);
	} finally {
		dropBuilds(command.id);
	}
}
