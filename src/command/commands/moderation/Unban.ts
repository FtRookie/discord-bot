import { InteractionContextType } from "discord.js";
import { Perms } from "../../../discord/Permissions.ts";
import { getRestriction, updateRestriction } from "../../../game/OpenCloud.ts";
import { resolveUser } from "../../../game/RobloxUsers.ts";
import { auditTag, Command, userOption } from "../../Command.ts";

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
		const current = await getRestriction(user.id);
		if (current?.gameJoinRestriction?.active !== true) {
			await interaction.editReply({
				content: `__${user.name}__ (${user.id}) is not currently banned`,
				allowedMentions: { parse: [] },
			});
			return;
		}
		// the unban would otherwise be attributed only to the shared API key
		await updateRestriction(user.id, {
			active: false,
			privateReason: `Unbanned by ${auditTag(interaction)}`.slice(0, 1000),
		});
		await interaction.editReply({
			content: `Unbanned __${user.name}__ (${user.id}).`,
			allowedMentions: { parse: [] },
		});
	},
});
