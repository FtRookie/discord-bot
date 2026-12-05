import { AttachmentBuilder, InteractionContextType } from "discord.js";
import { Config } from "../../../Config.ts";
import { type CommandAck, TargetedVerdict } from "../../../helpers/AckServer.ts";
import { NearestFirst, type UploadedPlot } from "../../../helpers/BuildRender.ts";
import type { RenderReply, RenderRequest } from "../../../helpers/BuildRenderWorker.ts";
import { DropBuilds, ExpectBuilds, type ServerBuilds, WaitBuilds } from "../../../helpers/BuildUploads.ts";
import { CreateCommand, PublishAndCollect } from "../../../helpers/GameCommands.ts";
import { type Page, type PageBody, Paginate } from "../../../helpers/Paginate.ts";
import { Perms } from "../../../helpers/Permissions.ts";
import { LookupNames, ResolveUser } from "../../../helpers/Roblox.ts";
import { Command, UserOption } from "../../Command.ts";

export const Builds = new Command({
	name: "builds",
	description: "Pictures of what everyone has built, one page per live server",
	permissions: Perms.Inspect,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		target: {
			string: { description: "JobId of one server (from /servers). Omit for every server", maxLength: 64 },
		},
		player: UserOption({ description: "Only this player's plot (username or UserID)", required: false }),
	},
	async execute(interaction) {
		const target = interaction.options.getString("target") ?? undefined;
		const playerInput = interaction.options.getString("player");
		const player = playerInput ? await ResolveUser(playerInput) : undefined;

		// published like every command — Kafka `bot.command` plus the MessagingService push — and acknowledged on
		// `game.command_execution` or /ack; only the blocks come back separately, being far too big for either
		const command = CreateCommand("builds", player ? { userId: player.id } : undefined, target);
		ExpectBuilds(command.id);
		let uploads: Map<string, ServerBuilds>;
		let acks: CommandAck[];
		let answering: CommandAck[];
		try {
			acks = await PublishAndCollect(command);
			answering = acks.filter((a) => a.outcome === "Success").slice(0, Config.builds.maxServers);
			if (answering.length === 0) {
				await interaction.editReply({
					content: nobody(acks, target, player?.name),
					allowedMentions: { parse: [] },
				});
				return;
			}

			await interaction.editReply(`Collecting builds from ${answering.length} server(s)…`);
			uploads = await WaitBuilds(
				command.id,
				answering.map((a) => a.jobId),
				Config.builds.uploadWaitMs,
			);
		} finally {
			DropBuilds(command.id);
		}

		const owners = [...uploads.values()].flatMap((u) => u.plots.map((p) => p.ownerId));
		const names = await LookupNames([...new Set(owners)]);
		const failures = acks
			.filter((a) => a.outcome === "Fail" || a.outcome === "Refused")
			.map(
				(a) =>
					`\`${a.jobId}\` ${a.outcome === "Fail" ? "errored" : "refused"}: ${a.response ?? "no reason given"}`,
			);

		// one render at a time, in page order, so the first page is ready first and the box is never saturated
		let queue: Promise<unknown> = Promise.resolve();
		const pages: Page[] = answering.map((ack, index) => {
			const heading = `**Server ${index + 1} / ${answering.length}** \`${ack.jobId}\` [${ack.kind ?? "?"}]`;
			const upload = uploads.get(ack.jobId);
			const footer = index === answering.length - 1 && failures.length > 0 ? `\n${failures.join("\n")}` : "";
			if (!upload) return `${heading}\nSaid yes, but its upload never arrived.${footer}`;

			const plots = upload.plots.filter((p) => p.blocks.length > 0);
			if (plots.length === 0) return `${heading}\nNothing built on ${upload.plots.length} plot(s).${footer}`;

			const pending = queue.then(() => picture(heading, plots, upload, names, footer));
			queue = pending.catch(() => {});
			return { pending, loading: `${heading}\nRendering ${count(plots)} block(s)…` };
		});

		await Paginate(interaction, pages);
	},
});

const count = (plots: UploadedPlot[]) => plots.reduce((sum, p) => sum + p.blocks.length, 0);

/** The plot's block ids, most used first with their counts, cut to `budget` characters with the rest counted */
function blockList(plot: UploadedPlot, budget: number): string {
	const counts = new Map<string, number>();
	for (const block of plot.blocks) counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
	const entries = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([id, n]) => `${id} ×${n}`);

	const kept: string[] = [];
	let used = 0;
	for (const [i, entry] of entries.entries()) {
		const rest = entries.length - i - 1;
		if (used + entry.length + (rest > 0 ? `, +${rest} more`.length : 0) > budget) break;
		kept.push(entry);
		used += entry.length + 2;
	}
	const dropped = entries.length - kept.length;
	if (dropped === 0) return kept.join(", ");
	return [...kept, `+${dropped} more`].join(", ");
}

async function picture(
	heading: string,
	plots: UploadedPlot[],
	upload: ServerBuilds,
	names: Map<number, string>,
	footer: string,
): Promise<PageBody> {
	const reply = await renderOffThread({ plots });
	if ("error" in reply) return { content: `${heading}\nCould not render: ${reply.error}${footer}` };

	const notes = [
		upload.missing > 0
			? `${upload.missing} of this server's uploads never arrived, so some blocks are missing.`
			: "",
		upload.truncated > 0 ? `${upload.truncated} block(s) over the game's cap were left out.` : "",
		reply.stats.unknown.length > 0 ? `Not drawn, too new for the bot: ${reply.stats.unknown.join(", ")}.` : "",
	].filter((n) => n);
	// the block lists share what is left of Discord's 2,000 characters once everything else is in
	const fixed = [heading, "Plots, nearest first:", ...notes].join("\n").length + footer.length;
	const each = Math.floor((1990 - fixed) / plots.length);
	const rows = NearestFirst(plots).map((p, i) => {
		const head = `${i + 1}. __${names.get(p.ownerId) ?? p.ownerId}__ — ${p.blocks.length} block(s): `;
		return head + blockList(p, each - head.length - 1);
	});
	const content = [heading, "Plots, nearest first:", ...rows, ...notes].join("\n") + footer;
	return {
		content: content.slice(0, 2000),
		files: [new AttachmentBuilder(Buffer.from(reply.png), { name: "builds.png" })],
	};
}

function renderOffThread(request: RenderRequest): Promise<RenderReply> {
	return new Promise((resolve) => {
		const worker = new Worker(new URL("../../../helpers/BuildRenderWorker.ts", import.meta.url).href);
		worker.onmessage = (event: MessageEvent<RenderReply>) => {
			worker.terminate();
			resolve(event.data);
		};
		worker.onerror = (event) => {
			worker.terminate();
			resolve({ error: event.message });
		};
		worker.postMessage(request);
	});
}

/** Why no server sent a picture: none up, all on an old build, or the target or player not there. */
function nobody(acks: CommandAck[], target: string | undefined, player: string | undefined): string {
	const failed = acks.find((a) => a.outcome === "Fail");
	if (failed) return `**Errored** on \`${failed.jobId}\`: ${failed.response ?? "unknown error"}.`;

	const verdict = TargetedVerdict(acks);
	const what = target ? `\`${target}\`` : player ? `A server with __${player}__ on it` : "No server";
	switch (verdict.kind) {
		case "silent":
			return `**Nothing answered** within ${Config.probe.windowMs / 1000}s — none up, or the build predates \`builds\`.`;
		case "unconfirmed":
			return `**Unconfirmed** — ${what} didn't answer, and ${verdict.stale.length} server(s) are on a build without \`builds\`.`;
		case "absent":
			return player && !target
				? `__${player}__ **has no plot** on any of the ${verdict.answered} server(s) that answered.`
				: `${what} **didn't answer** — ${verdict.answered} other server(s) did.`;
		case "acted":
			return `\`${verdict.ack.jobId}\` **refused**: ${verdict.ack.response ?? "no reason given"}.`;
	}
}
