import { InteractionContextType } from "discord.js";
import type { PublishFlags } from "../../../helpers/Watchers.ts";
import { NextPublish, SetNextPublish } from "../../../helpers/Watchers.ts";
import { Command } from "../../Command.ts";

export const NextPublishCommand = new Command({
	name: "nextpublish",
	description: "Change what the bot does on the next game publish (until the bot restarts)",
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	subcommands: {
		set: {
			description: "Set the flags for the next publish",
			options: {
				silent: { bool: { description: "Skip the changelog announcement and ping" } },
				restart: { bool: { description: "Warn and restart outdated servers (default true)" } },
			},
		},
		clear: { description: "Back to the defaults: announce and restart" },
		status: { description: "Show the flags the next publish will use" },
	},
	async execute(interaction) {
		switch (interaction.options.getSubcommand()) {
			case "set": {
				const current = NextPublish();
				SetNextPublish({
					silent: interaction.options.getBoolean("silent") ?? current.silent,
					restart: interaction.options.getBoolean("restart") ?? current.restart,
				});
				break;
			}
			case "clear":
				SetNextPublish({ silent: false, restart: true });
				break;
		}
		await interaction.editReply({
			content: `Next publish: ${describe(NextPublish())}`,
			allowedMentions: { parse: [] },
		});
	},
});

function describe(flags: PublishFlags): string {
	const announce = flags.silent ? "**no** announcement" : "announce the changelog";
	const restart = flags.restart ? "warn and restart outdated servers" : "**no** restart";
	return `${announce}, ${restart}.`;
}
