import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { giveWarning, slashContext } from "@/discord/Warns.ts";

export const Verbal = new Command({
	name: "verbal",
	description: "Give a member a verbal warning; it counts as a strike",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		member: { member: { description: "The member to warn", required: true } },
		reason: { string: { description: 'Why (defaults to "Verbal warning")', maxLength: 500 } },
	},
	async execute(interaction) {
		const user = interaction.options.getUser("member", true);
		const reason = interaction.options.getString("reason")?.trim() ?? "";
		const caseId = await giveWarning(slashContext(interaction), user, "verbal", reason);
		await interaction.editReply({ content: `Recorded case #${caseId}.`, allowedMentions: { parse: [] } });
	},
});
