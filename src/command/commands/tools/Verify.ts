import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { linksByDiscord, MAX_LINKS, normalizeCode, redeemCode } from "@/game/AccountLinks.ts";
import { rewardLink } from "@/game/LinkRewards.ts";
import { lookupNames } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";

export const Verify = new Command({
	name: "verify",
	description: "Link a Roblox account (up to 10), using the code /verify shows in game",
	permissions: Perms.None,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		code: { string: { description: "The code from typing /verify in game chat", required: true, maxLength: 20 } },
	},
	async execute(interaction) {
		const guild = interaction.guild;
		if (!guild) throw new UserError("Run this in the server, not in DMs.");

		const code = normalizeCode(interaction.options.getString("code", true));
		if (!code)
			throw new UserError("That isn't a code. It looks like `ABCD-1234`: type /verify in game chat to get one.");

		const robloxId = redeemCode(code, interaction.user.id);
		if (robloxId === undefined) {
			throw new UserError("That code is unknown or expired. Type /verify in game chat for a new one.");
		}

		await rewardLink(
			guild,
			interaction.user.id,
			robloxId,
			"Your account is linked, but the Lua Circuit could not be granted",
			"\nType /verify in game chat for a new code to try again.",
		);

		const name = (await lookupNames([robloxId]).catch(() => undefined))?.get(robloxId);
		const count = linksByDiscord(interaction.user.id).length;
		await interaction.editReply({
			content:
				`**Linked** — your Discord account is now linked to __${name ?? "your Roblox account"}__ (${robloxId}), and it can place the Lua Circuit.` +
				`\n-# ${count} of ${MAX_LINKS} Roblox accounts linked. Run /verify again with another account's code to add it.`,
			allowedMentions: { parse: [] },
		});
	},
});
