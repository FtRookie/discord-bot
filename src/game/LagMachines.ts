import { Config } from "@/Config.ts";
import type { ServerKind } from "@/game/Acks.ts";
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

/** Asks one server for its builds, as /builds does: its kind, and the builds scoring at least the threshold, worst first */
export async function findLagMachines(jobId: string): Promise<{ kind?: ServerKind; machines: LagMachine[] }> {
	const command = createCommand("builds", undefined, jobId);
	expectBuilds(command.id);
	try {
		const ack = (await publishAndCollect(command)).find((a) => a.jobId === jobId && a.outcome === "Success");
		if (!ack) return { machines: [] };
		if (ack.kind && ack.kind !== "public") return { kind: ack.kind, machines: [] };
		const upload = (await waitBuilds(command.id, [jobId], Config.builds.uploadWaitMs)).get(jobId);
		const machines = (upload?.plots ?? [])
			.map((plot) => ({ plot, ...lagScore(plot.blocks) }))
			.filter((m) => m.score >= Config.alerts.lagMachine.minScore)
			.sort((a, b) => b.score - a.score);
		return { kind: ack.kind, machines };
	} finally {
		dropBuilds(command.id);
	}
}
