import { InteractionContextType, MessageFlags } from "discord.js";
import { auditTag, Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { refreshPlayer, setPlayerBan } from "@/game/Grants.ts";
import { expiryTimestamp, updateRestriction } from "@/game/OpenCloud.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";
import { recordSoftBan } from "@/game/SoftBans.ts";
import { blockedWord, screen } from "@/util/Filter.ts";
import { formatDuration, parseDurationSeconds } from "@/util/Time.ts";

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

		if (options.getBoolean("soft") ?? false) {
			const until = seconds !== undefined ? Date.now() + seconds * 1000 : undefined;
			await setPlayerBan(user.id, {
				reason: displayReason ?? "",
				...(until !== undefined ? { until } : {}),
				soft: true,
			});
			await refreshPlayer(user.id);
			const audit = auditTag(interaction);
			recordSoftBan({
				userId: user.id,
				at: Date.now(),
				moderator: audit,
				banned: true,
				...(until !== undefined ? { expiresAt: until } : {}),
				...(reason ? { privateReason: reason } : {}),
				...(displayReason ? { displayReason } : {}),
			});
			console.log(`[ban] soft ban of ${user.id} by ${audit}${reason ? `: ${reason}` : ""}`);

			const lines = [
				`**Soft banned** __${user.name}__ (${user.id}) from public servers ` +
					(until !== undefined
						? `for **${formatDuration(`${seconds}s`)}**, expires <t:${Math.floor(until / 1000)}:R>.`
						: "**permanently**."),
				...(reason && reason !== displayReason ? ["> Private reason recorded — view with /banlog"] : []),
				...(displayReason ? [`> Reason: ${displayReason}`] : ["> No reason was given"]),
			];
			await interaction.editReply({ content: lines.join("\n"), allowedMentions: { parse: [] } });
			return;
		}

		// struck before the ban removes them, so the server still sees them; a failure never blocks the ban
		await publishAndCollect(createCommand("smite", { userId: user.id })).catch((err) =>
			console.error(`[ban] smite before banning ${user.id} failed:`, err),
		);

		const audit = auditTag(interaction);
		const result = await updateRestriction(user.id, {
			active: true,
			...(seconds !== undefined ? { duration: `${seconds}s` } : {}),
			privateReason: (reason ? `${reason} — ${audit}` : `Banned by ${audit}`).slice(0, 1000),
			...(displayReason ? { displayReason: displayReason.slice(0, 400) } : {}),
		});

		const expires = expiryTimestamp(result.gameJoinRestriction ?? {});
		// the reply may be public, so the private reason stays in /banlog
		const lines = [
			`**Banned** __${user.name}__ (${user.id}) ` +
				(seconds !== undefined
					? `for **${formatDuration(`${seconds}s`)}**${expires ? `, expires ${expires}` : ""}.`
					: "**permanently**."),
			...(reason ? ["> Private reason recorded — view with /banlog"] : []),
			...(displayReason ? [`> Reason: ${displayReason}`] : ["> No reason was given"]),
		];
		await interaction.editReply({ content: lines.join("\n"), allowedMentions: { parse: [] } });
	},
});
