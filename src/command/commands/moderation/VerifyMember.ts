import { InteractionContextType } from "discord.js";
import { Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { linkAccount, linkByRoblox, linksByDiscord, MAX_LINKS } from "@/game/AccountLinks.ts";
import { rewardLink } from "@/game/LinkRewards.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";

export const VerifyMember = new Command({
	name: "verify-member",
	description: "Link a Discord member to any Roblox account, without a code, as /verify would",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		member: { member: { description: "The Discord member to link", required: true } },
		roblox: userOption({ description: "The Roblox username or ID to link to them" }),
	},
	async execute(interaction) {
		const guild = interaction.guild;
		if (!guild) throw new UserError("Run this in the server, not in DMs.");

		const member = interaction.options.getUser("member", true);
		const user = await resolveUser(interaction.options.getString("roblox", true));
		const previous = linkByRoblox(user.id);
		linkAccount(member.id, user.id);
		await rewardLink(guild, member.id, user.id, "Linked, but the Lua Circuit could not be granted");

		const moved =
			previous && previous.discordId !== member.id
				? `\n-# It was linked to <@${previous.discordId}> before.`
				: "";
		await interaction.editReply({
			content:
				`**Linked** <@${member.id}> to __${user.name}__ (\`${user.id}\`), and they can place the Lua Circuit.` +
				`\n-# ${linksByDiscord(member.id).length} of ${MAX_LINKS} Roblox accounts linked to them.${moved}`,
			allowedMentions: { parse: [] },
		});
	},
});
