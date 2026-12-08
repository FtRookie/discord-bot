import { AttachmentBuilder, EmbedBuilder, InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { type Page, type PageBody, paginate } from "@/discord/Paginate.ts";
import { Perms } from "@/discord/Permissions.ts";
import { type CommandAck, targetedVerdict } from "@/game/Acks.ts";
import { assetImages } from "@/game/builds/AssetImages.ts";
import type { RenderReply, RenderRequest } from "@/game/builds/BuildRenderWorker.ts";
import type { UploadedPlot } from "@/game/builds/BuildsUpload.ts";
import { dropBuilds, expectBuilds, heldBuilds, type ServerBuilds, waitBuilds } from "@/game/builds/BuildUploads.ts";
import { readSavedSlot, SAVE_VERSION_AS_LOADED } from "@/game/builds/SavedSlots.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { lookupNames, resolveUser } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";

export const Builds = new Command({
	name: "builds",
	description: "Pictures of what everyone has built, one page per player; a player on no server shows saved builds",
	permissions: Perms.Inspect,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		target: {
			string: { description: "JobId of one server (from /servers). Omit for every server", maxLength: 64 },
		},
		player: userOption({ description: "Only this player's plot (username or UserID)", required: false }),
		index: {
			integer: {
				description: "Render the player's save slot of this number (Slot 1 = 1) instead of what is loaded",
				min: 1,
				max: 1000,
			},
		},
	},
	async execute(interaction) {
		const target = interaction.options.getString("target") ?? undefined;
		const playerInput = interaction.options.getString("player");
		const player = playerInput ? await resolveUser(playerInput) : undefined;
		const index = interaction.options.getInteger("index");

		if (index !== null) {
			if (!player) throw new UserError("Give a player to read the save slot of.");
			await savedSlot(interaction, player, index);
			return;
		}

		// acked like any command; the blocks are too big for an ack, so they arrive as a separate upload
		const command = createCommand("builds", player ? { userId: player.id } : undefined, target);
		expectBuilds(command.id);
		let uploads: Map<string, ServerBuilds>;
		let acks: CommandAck[];
		let answering: CommandAck[];
		try {
			acks = await publishAndCollect(command);
			// servers whose upload already landed come first, since past the cap every other upload was refused
			const held = heldBuilds(command.id);
			answering = acks
				.filter((a) => a.outcome === "Success")
				.sort((a, b) => Number(held.has(b.jobId)) - Number(held.has(a.jobId)))
				.slice(0, Config.builds.maxServers);
			if (answering.length === 0) {
				const reader = acks[0];
				if (
					player &&
					!target &&
					reader &&
					!acks.some((a) => a.outcome === "Fail") &&
					targetedVerdict(acks).kind === "absent"
				) {
					await savedBuilds(interaction, player, reader.jobId);
					return;
				}
				await interaction.editReply({
					content: nobody(acks, target, player?.name),
					allowedMentions: { parse: [] },
				});
				return;
			}

			await interaction.editReply(`Collecting builds from ${answering.length} server(s)…`);
			uploads = await waitBuilds(
				command.id,
				answering.map((a) => a.jobId),
				Config.builds.uploadWaitMs,
			);
		} finally {
			dropBuilds(command.id);
		}

		const owners = [...uploads.values()].flatMap((u) => u.plots.map((p) => p.ownerId));
		const names = await lookupNames([...new Set(owners)]);
		const failures = acks
			.filter((a) => a.outcome === "Fail" || a.outcome === "Refused")
			.map(
				(a) =>
					`\`${a.jobId}\` ${a.outcome === "Fail" ? "errored" : "refused"}: ${a.response ?? "no reason given"}`,
			);

		const rendered = renderQueue();
		const pages: Page[] = answering.flatMap((ack, index): Page[] => {
			const server = `**Server ${index + 1} / ${answering.length}** · ${ack.kind ?? "?"}\n-# \`${ack.jobId}\``;
			const upload = uploads.get(ack.jobId);
			if (!upload) return [`${server}\nSaid yes, but its upload never arrived.`];

			const plots = upload.plots
				.filter((p) => p.blocks.length > 0)
				.sort((a, b) => b.blocks.length - a.blocks.length);
			if (plots.length === 0) return [`${server}\nNothing built on ${upload.plots.length} plot(s).`];

			return plots.map((plot, i) => {
				const heading = `${server}\n**Plot ${i + 1} / ${plots.length}**`;
				return rendered(plotText(heading, plot, upload, names), plot);
			});
		});
		if (failures.length > 0) pages.push(failures.join("\n").slice(0, 2000));

		await paginate(interaction, pages);
	},
});

// one slot, read from the backend directly: no server needs to be up
async function savedSlot(
	interaction: Parameters<typeof Builds.execute>[0],
	player: { id: number; name: string },
	slot: number,
): Promise<void> {
	const heading = `__${player.name}__ · **Saved Slot ${slot}**`;
	const saved = await readSavedSlot(player.id, slot - 1);
	const plot = saved?.upload.plots[0];
	if (!saved || !plot) {
		await interaction.editReply({ content: `${heading}\nNothing saved.`, allowedMentions: { parse: [] } });
		return;
	}
	const text =
		saved.version < SAVE_VERSION_AS_LOADED
			? `${heading}\n-# Saved by an old game version (v${saved.version}): a few blocks may look as they did then.`
			: heading;
	const names = new Map([[player.id, player.name]]);
	await paginate(interaction, [renderQueue()(plotText(text, plot, { ...saved.upload, missing: 0 }, names), plot)]);
}

// for a player on no server: a server that answered reads their saves from the save store
async function savedBuilds(
	interaction: Parameters<typeof Builds.execute>[0],
	player: { id: number; name: string },
	jobId: string,
): Promise<void> {
	const absent = `__${player.name}__ is on no server.`;
	const command = createCommand("savedBuilds", { userId: player.id }, jobId);
	expectBuilds(command.id);
	let upload: ServerBuilds | undefined;
	try {
		const ack = (await publishAndCollect(command)).find((a) => a.jobId === jobId);
		if (ack?.outcome !== "Success") {
			const why = !ack
				? "the server stopped answering"
				: ack.outcome === "Unsupported"
					? "the server is on a build without `savedBuilds`"
					: `${ack.outcome}: ${ack.response ?? "no reason given"}`;
			await interaction.editReply({
				content: `${absent} Could not read their saved builds — ${why}.`.slice(0, 2000),
				allowedMentions: { parse: [] },
			});
			return;
		}

		await interaction.editReply({
			content: `${absent} Reading their saved builds…`,
			allowedMentions: { parse: [] },
		});
		upload = (await waitBuilds(command.id, [jobId], Config.builds.uploadWaitMs)).get(jobId);
	} finally {
		dropBuilds(command.id);
	}
	if (!upload) {
		await interaction.editReply({
			content: `${absent} The server said yes, but its upload never arrived.`,
			allowedMentions: { parse: [] },
		});
		return;
	}

	const saved = upload;
	const names = new Map([[player.id, player.name]]);
	const rendered = renderQueue();
	const pages = saved.plots.map((plot, i): Page => {
		const heading = `${absent}\n**Saved slot ${plot.slot ?? "?"}** · ${i + 1} / ${saved.plots.length}`;
		if (plot.blocks.length > 0) return rendered(plotText(heading, plot, saved, names), plot);
		if (plot.error === "empty") return `${heading}\nNothing saved.`;
		return `${heading}\nCould not read: ${plot.error ?? "no blocks"}`.slice(0, 2000);
	});
	await paginate(interaction, pages);
}

// one render at a time, so the next page opened is not slowed by the others and the box is never saturated
function renderQueue(): (text: string, plot: UploadedPlot) => Page {
	let queue: Promise<unknown> = Promise.resolve();
	return (text, plot) => {
		const embeds = [blockList(plot)];
		return {
			make: (signal) => {
				const made = queue.then(() => picture(text, embeds, plot, signal));
				queue = made.catch(() => {});
				return made;
			},
			loading: `${text}\nRendering…`,
			embeds,
		};
	};
}

const EMBED_TEXT = 4096; // Discord's cap on an embed description

/** A plot's block counts as an embed, one kind a line, most used first */
export function blockList(plot: UploadedPlot): EmbedBuilder {
	const counts = new Map<string, number>();
	for (const block of plot.blocks) counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
	const entries = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
	const width = String(entries[0]?.[1] ?? 0).length;

	const lines: string[] = [];
	let used = "```\n```".length;
	for (const [i, [id, n]] of entries.entries()) {
		const line = `${String(n).padStart(width)}  ${id}`;
		const rest = entries.length - i - 1;
		const tail = rest > 0 ? `\n+${rest} more`.length : 0;
		if (used + line.length + 1 + tail > EMBED_TEXT) {
			lines.push(`+${entries.length - i} more`);
			break;
		}
		lines.push(line);
		used += line.length + 1;
	}
	return new EmbedBuilder()
		.setTitle(`${plot.blocks.length.toLocaleString("en-US")} blocks · ${entries.length} kinds`)
		.setDescription(`\`\`\`\n${lines.join("\n")}\n\`\`\``);
}

function plotText(heading: string, plot: UploadedPlot, upload: ServerBuilds, names: Map<number, string>): string {
	const owner = `__${names.get(plot.ownerId) ?? "?"}__ (\`${plot.ownerId}\`)`;
	const notes = [
		upload.missing > 0
			? `-# ${upload.missing} of this server's uploads never arrived, so some blocks may be missing.`
			: "",
		upload.truncated > 0 ? `-# ${upload.truncated} block(s) over the game's per-server cap were left out.` : "",
	].filter((n) => n);
	return [heading, owner, ...notes].join("\n");
}

async function picture(
	text: string,
	embeds: EmbedBuilder[],
	plot: UploadedPlot,
	signal: AbortSignal,
): Promise<PageBody> {
	const images = await assetImages([plot], signal);
	const reply = await renderOffThread({ plots: [plot], images }, signal);
	if ("error" in reply) return { content: `${text}\nCould not render: ${reply.error}`.slice(0, 2000), embeds };

	const unknown =
		reply.stats.unknown.length > 0 ? `\n-# Not drawn, too new for the bot: ${reply.stats.unknown.join(", ")}.` : "";
	return {
		content: `${text}${unknown}`.slice(0, 2000),
		embeds,
		files: [new AttachmentBuilder(Buffer.from(reply.png), { name: "build.png" })],
	};
}

function renderOffThread(request: RenderRequest, signal: AbortSignal): Promise<RenderReply> {
	return new Promise((resolve, reject) => {
		if (signal.aborted) {
			reject(signal.reason);
			return;
		}

		const worker = new Worker(new URL("../../../game/builds/BuildRenderWorker.ts", import.meta.url).href);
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

// why no server sent a picture
function nobody(acks: CommandAck[], target: string | undefined, player: string | undefined): string {
	const failed = acks.find((a) => a.outcome === "Fail");
	if (failed) return `**Errored** on \`${failed.jobId}\`: ${failed.response ?? "unknown error"}.`;

	const verdict = targetedVerdict(acks);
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
