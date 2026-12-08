import { InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import type { CommandAck } from "@/game/Acks.ts";
import { targetedVerdict } from "@/game/Acks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { feedAnnouncement } from "@/game/KafkaFeeds.ts";
import { UserError } from "@/util/Errors.ts";
import { blockedWord, screen } from "@/util/Filter.ts";

// capped, so a wide failure can't overflow Discord's message limit
const jobIds = (acks: CommandAck[]): string => {
	const shown = acks.slice(0, 8).map((a) => `\`${a.jobId}\``);
	return acks.length > 8 ? `${shown.join(", ")} …and ${acks.length - 8} more` : shown.join(", ");
};

export const Announce = new Command({
	name: "announce",
	description: "Broadcast an announcement to everyone in the live game",
	permissions: Perms.Announce,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		text: {
			string: {
				description: "The announcement (max 400 characters)",
				required: true,
				maxLength: 400,
			},
		},
		display: {
			string: {
				description: "Where it shows in-game. Default: both",
				choices: {
					chat: "chat",
					popup: "popup",
					both: "both",
				},
			},
		},
		duration: {
			integer: {
				description: "Seconds it keeps showing to players who join late. Default: 60",
				min: 0,
				max: 3600,
			},
		},
		target: {
			string: { description: "JobId of one server (from /servers). Omit to announce to all", maxLength: 64 },
		},
	},
	async execute(interaction) {
		const text = interaction.options.getString("text", true);
		if (text.length > 400) throw new UserError("That announcement is too long (max 400 characters).");
		const display = interaction.options.getString("display") ?? "both";
		const ttl = interaction.options.getInteger("duration") ?? 60;
		const target = interaction.options.getString("target") ?? undefined;

		const hit = screen(text);
		if (hit) throw blockedWord(hit, "your announcement");

		// as each server confirms, so the line lands among that server's chat where players saw it
		const logged = new Set<string>();
		const logShown = async (acks: CommandAck[]) => {
			for (const ack of acks) {
				if (ack.outcome !== "Success" || logged.has(ack.jobId)) continue;
				feedAnnouncement(text, ack.jobId, logged.size === 0);
				logged.add(ack.jobId);
			}
		};
		const acks = await publishAndCollect(createCommand("announce", { text, display, ttl }, target), logShown);
		await logShown(acks);
		const scope = `${display}, replays ${ttl}s`;
		const response = target ? targetedReply(acks, target, scope) : broadcastReply(acks, scope, text);

		await interaction.editReply({ content: response, allowedMentions: { parse: [] } });
	},
});

function broadcastReply(acks: CommandAck[], scope: string, text: string): string {
	const shown = acks.filter((a) => a.outcome === "Success").length;
	const failed = acks.filter((a) => a.outcome === "Fail");
	const stale = acks.filter((a) => a.outcome === "Unsupported");
	const anomalies = acks.filter((a) => a.outcome === "Nothing" || a.outcome === "Refused");

	const lines = [`**Announced** (${scope}) — shown on ${shown} server(s):\n> ${text}`];
	if (acks.length === 0) lines.push("_No server answered in time — it may still show via catch-up._");
	if (failed.length > 0) lines.push(`⚠️ errored on ${failed.length}: ${jobIds(failed)}`);
	if (stale.length > 0) lines.push(`${stale.length} on an old build, not shown: ${jobIds(stale)}`);
	if (anomalies.length > 0)
		lines.push(`⚠️ unexpected outcome (shouldn't happen for a broadcast): ${jobIds(anomalies)}`);
	return lines.join("\n");
}

function targetedReply(acks: CommandAck[], target: string, scope: string): string {
	const verdict = targetedVerdict(acks);
	switch (verdict.kind) {
		case "acted":
			return verdict.outcome === "Success"
				? `**Announced** to \`${target}\` (${scope}).`
				: `**Errored** announcing to \`${verdict.ack.jobId}\`: ${verdict.ack.response ?? "unknown error"}.`;
		case "unconfirmed":
			return `**Unconfirmed** — \`${target}\` didn't answer, and ${verdict.stale.length} server(s) are on an old build.`;
		case "absent":
			return `\`${target}\` **isn't running** — ${verdict.answered} other server(s) answered, none was it. It may have shut down.`;
		case "silent":
			return `**Nothing answered** within ${Config.probe.windowMs / 1000}s — unconfirmed; it may still show via catch-up.`;
	}
}
