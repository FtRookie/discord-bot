import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { removeCase, removedEmbed } from "@/discord/Warns.ts";

export const Unwarn = new Command({
	name: "unwarn",
	description: "Take a case off a member's record",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		case: { integer: { description: "The case number", required: true, min: 1 } },
		reason: { string: { description: "Why it's being removed", maxLength: 500 } },
	},
	async execute(interaction) {
		const id = interaction.options.getInteger("case", true);
		const reason = interaction.options.getString("reason")?.trim() ?? "";
		const warn = await removeCase(id, interaction.user, reason);
		await interaction.editReply({ embeds: [removedEmbed(warn)], allowedMentions: { parse: [] } });
	},
});
