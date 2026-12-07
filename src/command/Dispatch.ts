import { type Interaction, MessageFlags } from "discord.js";
import { Commands } from "@/command/Commands.ts";
import { logCommandRun } from "@/discord/CommandLog.ts";
import { can } from "@/discord/Permissions.ts";
import { UserError } from "@/util/Errors.ts";

const UNLOGGED = new Set(["reminder", "verify"]); // self-serve: every use would be noise in the log

export async function runCommand(interaction: Interaction): Promise<void> {
	if (!interaction.isChatInputCommand()) return;
	const command = Commands.find((cmd) => cmd.data.name === interaction.commandName);
	if (!command) return;
	let error: string | undefined;
	try {
		// member permissions can't be enforced outside a guild, whatever context the builder set
		if (!interaction.inGuild()) throw new UserError("This command only works in a server.");
		if (!can(interaction.user.id, command.permissions))
			throw new UserError("You don't have permission to use this.");
		await command.execute(interaction);
	} catch (err) {
		let content: string;
		if (err instanceof UserError) {
			content = err.message.slice(0, 1900);
		} else {
			console.error(`[/${interaction.commandName}] failed:`, err);
			content = "Something went wrong — check the bot logs.";
		}
		// the interaction may already have expired
		const respond =
			interaction.deferred || interaction.replied
				? interaction.editReply({ content, allowedMentions: { parse: [] } })
				: interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
		await respond.catch((replyErr) => console.error(`[/${interaction.commandName}] error reply failed:`, replyErr));
		error = content;
	}
	if (!UNLOGGED.has(interaction.commandName)) await logCommandRun(interaction, error);
}
