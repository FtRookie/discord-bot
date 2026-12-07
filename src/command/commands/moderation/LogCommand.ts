import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { logChannel, setLogChannel } from "@/discord/Log.ts";
import { Perms } from "@/discord/Permissions.ts";

export const LogCommand = new Command({
	name: "log",
	description: "Post moderation events, game alerts and deleted or edited messages to a channel (again to turn off)",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: { channel: { channel: { description: "The log channel", required: true } } },
	async execute(interaction) {
		const channel = interaction.options.getChannel("channel", true);
		let content: string;
		// a toggle, so one command both starts and stops it
		if (logChannel() === channel.id) {
			setLogChannel(undefined);
			content = `Stopped logging to <#${channel.id}>.`;
		} else {
			setLogChannel(channel.id);
			content =
				`Logging to <#${channel.id}>: honeypot bans and unbans, deleted and edited messages, and game alerts ` +
				"(loud audio, low server performance). " +
				"Keep it private — deleted messages are reposted there in full. Run `/log` on it again to stop.";
		}
		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
