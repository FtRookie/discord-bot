import { type Interaction, MessageFlags } from "discord.js";
import { LogCommandRun } from "../discord/CommandLog.ts";
import { Can } from "../discord/Permissions.ts";
import { UserError } from "../util/Errors.ts";
import { Commands } from "./Commands.ts";

// self-serve commands whose every use would only be noise in the log
const UNLOGGED = new Set(["lua", "reminder", "verify"]);

export async function RunCommand(interaction: Interaction): Promise<void> {
	if (!interaction.isChatInputCommand()) return;
	const command = Commands.find((cmd) => cmd.data.name === interaction.commandName);
	if (!command) return;
	let error: string | undefined;
	try {
		// the builders set a guild-only context, but member permissions are unenforceable outside guilds
		if (!interaction.inGuild()) throw new UserError("This command only works in a server.");
		if (!Can(interaction.user.id, command.permissions))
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
		// best-effort: the interaction may already be dead
		const respond =
			interaction.deferred || interaction.replied
				? interaction.editReply({ content, allowedMentions: { parse: [] } })
				: interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
		await respond.catch((replyErr) => console.error(`[/${interaction.commandName}] error reply failed:`, replyErr));
		error = content;
	}
	if (!UNLOGGED.has(interaction.commandName)) await LogCommandRun(interaction, error);
}
