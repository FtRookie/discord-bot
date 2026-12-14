import { InteractionContextType } from "discord.js";
import { auditTag, Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { getPlayerBan, refreshPlayer, setPlayerBan } from "@/game/Grants.ts";
import { getRestriction, updateRestriction } from "@/game/OpenCloud.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";
import { recordSoftBan } from "@/game/SoftBans.ts";

export const Unban = new Command({
	name: "unban",
	description: "Lift a Roblox game ban",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	timeout: 15,
	options: {
		user: userOption(),
	},
	async execute(interaction) {
		await interaction.deferReply();
		const user = await resolveUser(interaction.options.getString("user", true));
		const [current, soft] = await Promise.all([getRestriction(user.id), getPlayerBan(user.id)]);
		const hard = current?.gameJoinRestriction?.active === true;
		if (!hard && soft === false) {
			await interaction.editReply({
				content: `__${user.name}__ (${user.id}) is not currently banned`,
				allowedMentions: { parse: [] },
			});
			return;
		}
		if (hard) {
			await updateRestriction(user.id, {
				active: false,
				privateReason: `Unbanned by ${auditTag(interaction)}`.slice(0, 1000),
			});
		}
		if (soft !== false) {
			await setPlayerBan(user.id, false);
			await refreshPlayer(user.id);
			recordSoftBan({ userId: user.id, at: Date.now(), moderator: auditTag(interaction), banned: false });
		}
		await interaction.editReply({
			content: `Unbanned __${user.name}__ (${user.id})${hard ? "" : " from their soft ban"}.`,
			allowedMentions: { parse: [] },
		});
	},
});
