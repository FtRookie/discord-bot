import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { giveMute, muteSeconds, slashContext } from "@/discord/Warns.ts";

export const Mute = new Command({
	name: "mute",
	description: "Time out a member and put it on their record",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		member: { member: { description: "The member to mute", required: true } },
		duration: {
			string: { description: "How long, like 30m, 12h or 7d (at most 28d)", required: true, maxLength: 20 },
		},
		reason: { string: { description: "Why", required: true, maxLength: 500 } },
	},
	async execute(interaction) {
		const user = interaction.options.getUser("member", true);
		const seconds = muteSeconds(interaction.options.getString("duration", true));
		const reason = interaction.options.getString("reason", true).trim();
		const caseId = await giveMute(slashContext(interaction), user, seconds, reason);
		await interaction.editReply({ content: `Recorded case #${caseId}.`, allowedMentions: { parse: [] } });
	},
});
