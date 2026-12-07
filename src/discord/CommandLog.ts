import {
	ApplicationCommandOptionType,
	type ChatInputCommandInteraction,
	type CommandInteractionOption,
	EmbedBuilder,
} from "discord.js";
import { buttons, clip, LogColor, log, logChannel, when } from "@/discord/Log.ts";

// commands not listed here only read, and log gray
const COMMAND_COLOR: Record<string, number> = {
	ban: LogColor.Ban,
	kick: LogColor.Remove,
	unban: LogColor.Lift,
	announce: LogColor.Change,
	blocks: LogColor.Change,
	log: LogColor.Change,
	reaction: LogColor.Change,
	reply: LogColor.Change,
	"phrase-response": LogColor.Change,
};

// subcommands that only read, whatever their command's level
const READ_ONLY_SUBCOMMANDS = new Set(["list", "status"]);

function commandColor(interaction: ChatInputCommandInteraction): number {
	if (READ_ONLY_SUBCOMMANDS.has(interaction.options.getSubcommand(false) ?? "")) return LogColor.Info;
	return COMMAND_COLOR[interaction.commandName] ?? LogColor.Info;
}

function optionValue(option: CommandInteractionOption): string {
	switch (option.type) {
		case ApplicationCommandOptionType.Attachment:
			return option.attachment?.name ?? "attachment";
		// as mentions, so they render as links
		case ApplicationCommandOptionType.Channel:
			return `<#${option.value}>`;
		case ApplicationCommandOptionType.User:
			return `<@${option.value}>`;
		case ApplicationCommandOptionType.Role:
			return `<@&${option.value}>`;
		case ApplicationCommandOptionType.Mentionable:
			return option.role ? `<@&${option.value}>` : `<@${option.value}>`;
		default:
			return String(option.value) || "*empty*";
	}
}

function invocation(interaction: ChatInputCommandInteraction): string {
	const names = [`/${interaction.commandName}`];
	const lines: string[] = [];
	const walk = (options: readonly CommandInteractionOption[]) => {
		for (const option of options) {
			if (
				option.type === ApplicationCommandOptionType.Subcommand ||
				option.type === ApplicationCommandOptionType.SubcommandGroup
			) {
				names.push(option.name);
				walk(option.options ?? []);
			} else {
				lines.push(`**${option.name}:** ${clip(optionValue(option), 400)}`);
			}
		}
	};
	walk(interaction.options.data);
	return [`**${names.join(" ")}**`, ...lines].join("\n");
}

// read back from the reply itself, so every command is covered alike
async function replyText(interaction: ChatInputCommandInteraction): Promise<string> {
	const reply = await interaction.fetchReply().catch(() => null);
	if (!reply) return "(no reply)";
	const parts = [reply.content];
	for (const embed of reply.embeds) parts.push([embed.title, embed.description].filter(Boolean).join(" — "));
	if (reply.attachments.size) parts.push(`[attachments: ${reply.attachments.map((a) => a.name).join(", ")}]`);
	return parts.filter(Boolean).join("\n") || "(empty reply)";
}

// error: the message the user was shown when it threw, permission refusals included
export async function logCommandRun(interaction: ChatInputCommandInteraction, error?: string): Promise<void> {
	if (!logChannel()) return;
	const result = error ?? (await replyText(interaction));
	const embed = new EmbedBuilder()
		.setColor(error ? LogColor.Failed : commandColor(interaction))
		.setTitle(`Command: /${interaction.commandName}${error ? " (failed)" : ""}`)
		.setDescription(
			[
				`**By:** <@${interaction.user.id}>　**In:** <#${interaction.channelId}>`,
				"",
				invocation(interaction),
				"",
				error ? "**Error**" : "**Result**",
				clip(result, 1500),
				"",
				`**Ran** ${when(interaction.createdTimestamp)}`,
			].join("\n"),
		);
	await log(embed, buttons(interaction.user.id));
}
