import { InteractionContextType } from "discord.js";
import { auditTag, Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { banPlayer } from "@/game/Bans.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";

const DAY_SECONDS = 24 * 60 * 60;

type Preset = { label: string; days: number; soft: boolean; displayReason: string };

const PRESETS: Record<string, Preset> = {
	lagging: { label: "Lagging Servers", days: 1, soft: true, displayReason: "Lagging Servers" },
	harassment: { label: "Harassment", days: 1, soft: true, displayReason: "Harassing Players" },
	inappropriate: { label: "Inappropriate Builds", days: 3, soft: false, displayReason: "Inappropriate Build" },
};

const describe = (p: Preset) => `${p.label}: ${p.days}d${p.soft ? " soft" : ""}`;

export const BanPreset = new Command({
	name: "ban-preset",
	description: "Ban a Roblox user for a common offence, with its set length and reason",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	options: {
		user: userOption(),
		preset: {
			string: {
				description: "The offence",
				required: true,
				choices: Object.fromEntries(Object.entries(PRESETS).map(([key, p]) => [describe(p), key])),
			},
		},
		comment: {
			string: {
				description: "Private note kept with the reason (view with /banlog)",
				maxLength: 800,
			},
		},
	},

	async execute(interaction) {
		const options = interaction.options;
		const preset = PRESETS[options.getString("preset", true)];
		if (!preset) throw new Error("unknown ban preset");
		const comment = options.getString("comment")?.trim();

		await interaction.deferReply();
		const user = await resolveUser(options.getString("user", true));
		const content = await banPlayer({
			user,
			seconds: preset.days * DAY_SECONDS,
			reason: comment ? `${preset.label}: ${comment}` : preset.label,
			displayReason: preset.displayReason,
			soft: preset.soft,
			audit: auditTag(interaction),
		});
		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
