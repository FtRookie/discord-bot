import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { giveWarning, slashContext } from "@/discord/Warns.ts";

export const Warn = new Command({
	name: "warn",
	description: "Warn a member; strikes escalate to mutes, then a ban",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		member: { member: { description: "The member to warn", required: true } },
		reason: { string: { description: "Why", required: true, maxLength: 500 } },
	},
	async execute(interaction) {
		const user = interaction.options.getUser("member", true);
		const reason = interaction.options.getString("reason", true).trim();
		const caseId = await giveWarning(slashContext(interaction), user, "warn", reason);
		await interaction.editReply({ content: `Recorded case #${caseId}.`, allowedMentions: { parse: [] } });
	},
});
