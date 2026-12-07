import { InteractionContextType, MessageFlags } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import type { Keyword, keywordStore } from "@/responses/KeywordStore.ts";

/** /reaction and /reply: add, remove and list a keyword binding over a store. */
export function keywordCommand(args: {
	name: string;
	noun: string;
	plural: string; // "replies", not "replys"
	description: string;
	addDescription: string;
	store: keywordStore;
	value: { name: string; description: string; maxLength?: number };
	added: (match: string, value: string) => string; // confirmation for a new binding
	format: (entry: Keyword) => string; // rendering in the list
}): Command {
	const { store, noun, plural, value } = args;

	return new Command({
		name: args.name,
		description: args.description,
		permissions: Perms.Configure,
		contexts: InteractionContextType.Guild,
		subcommands: {
			add: {
				description: args.addDescription,
				options: {
					match: { string: { description: "Substring to match, case-insensitive", required: true } },
					[value.name]: {
						string: { description: value.description, required: true, maxLength: value.maxLength },
					},
				},
			},
			remove: {
				description: `Remove a keyword ${noun}`,
				options: { match: { string: { description: "Keyword to remove", required: true } } },
			},
			list: { description: `List keyword ${plural}` },
		},
		async execute(interaction) {
			let reply: string;
			switch (interaction.options.getSubcommand()) {
				case "add": {
					const match = interaction.options.getString("match", true);
					const bound = interaction.options.getString(value.name, true);
					store.add(match, bound);
					reply = args.added(match.toLowerCase(), bound);
					break;
				}
				case "remove": {
					const match = interaction.options.getString("match", true);
					reply = store.remove(match)
						? `Removed "${match.toLowerCase()}"`
						: `No ${noun} bound to "${match.toLowerCase()}"`;
					break;
				}
				default:
					reply = store.items.map(args.format).join("\n") || `No ${plural} bound.`;
			}

			await interaction.reply({ content: reply, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
		},
	});
}
