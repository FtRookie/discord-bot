import { InteractionContextType, MessageFlags } from "discord.js";
import { auditTag, Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { banPlayer } from "@/game/Bans.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";
import { blockedWord, screen } from "@/util/Filter.ts";
import { parseDurationSeconds } from "@/util/Time.ts";

const PERMANENT_WORDS = ["perm", "permanent", "forever"];

export const Ban = new Command({
	name: "ban",
	description: "Ban a Roblox user from the game",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	options: {
		user: userOption(),
		duration: {
			string: {
				description: 'How long, e.g. "30m", "12h", "7d", "1w2d" — omit for a permanent ban',
				maxLength: 40,
			},
		},
		reason: {
			string: {
				description: "Private moderation reason (view with /banlog)",
				maxLength: 900,
			},
		},
		display_reason: {
			string: {
				description: "Reason shown to the banned user",
				maxLength: 400,
			},
		},
		visible: {
			bool: {
				description: "Whether or not the ban message is visible, default true",
			},
		},
		soft: {
			bool: {
				description: "Ban from public servers only; private servers stay open. Default false, a full ban",
			},
		},
	},

	async execute(interaction) {
		const options = interaction.options;
		const durationInput = options.getString("duration");
		const seconds =
			durationInput && !PERMANENT_WORDS.includes(durationInput.trim().toLowerCase())
				? parseDurationSeconds(durationInput, ", or omit it for a permanent ban")
				: undefined;
		const displayReason = options.getString("display_reason");
		const reason = options.getString("reason") ?? displayReason;

		// checked before the reply exists, so the error quoting the word goes out ephemeral
		const hit = displayReason ? screen(displayReason) : undefined;
		if (hit) throw blockedWord(hit, "the public reason");

		await interaction.deferReply((options.getBoolean("visible") ?? true) ? {} : { flags: MessageFlags.Ephemeral });
		const user = await resolveUser(options.getString("user", true));

		const content = await banPlayer({
			user,
			seconds,
			reason,
			displayReason,
			soft: options.getBoolean("soft") ?? false,
			audit: auditTag(interaction),
		});
		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
