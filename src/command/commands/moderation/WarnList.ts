import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { activeWarns, warnsEmbed } from "@/discord/Warns.ts";

export const WarnList = new Command({
	name: "warns",
	description: "List a member's active warnings, mutes and bans",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		member: { member: { description: "The member to look up", required: true } },
	},
	async execute(interaction) {
		const user = interaction.options.getUser("member", true);
		await interaction.editReply({
			embeds: [warnsEmbed(user, activeWarns(user.id))],
			allowedMentions: { parse: [] },
		});
	},
});
