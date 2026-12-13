import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { verifyWithCode } from "@/game/LinkRewards.ts";
import { UserError } from "@/util/Errors.ts";

export const Verify = new Command({
	name: "verify",
	description: "Link a Roblox account (up to 10), using the code /verify shows in game",
	permissions: Perms.None,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		code: { string: { description: "The code from typing /verify in game chat", required: true, maxLength: 20 } },
	},
	async execute(interaction) {
		const guild = interaction.guild;
		if (!guild) throw new UserError("Run this in the server, not in DMs.");
		const content = await verifyWithCode(guild, interaction.user.id, interaction.options.getString("code", true));
		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
