import { InteractionContextType } from "discord.js";
import { NormalizeCode, RedeemCode } from "../../../helpers/AccountLinks.ts";
import { GrantAchievement, GrantAtLeast, RefreshPlayer } from "../../../helpers/Grants.ts";
import { EnsureRole, Perms } from "../../../helpers/Permissions.ts";
import { LookupNames, UserError } from "../../../helpers/Roblox.ts";
import { Command } from "../../Command.ts";
import { LUA_BLOCK_ID, LUA_VERIFIED_ROLE } from "../moderation/Lua.ts";

export const Verify = new Command({
	name: "verify",
	description: "Link your Roblox account, using the code /verify shows in game",
	permissions: Perms.None,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		code: { string: { description: "The code from typing /verify in game chat", required: true, maxLength: 20 } },
	},
	async execute(interaction) {
		const guild = interaction.guild;
		if (!guild) throw new UserError("Run this in the server, not in DMs.");

		const code = NormalizeCode(interaction.options.getString("code", true));
		if (!code)
			throw new UserError("That isn't a code. It looks like `ABCD-1234`: type /verify in game chat to get one.");

		const robloxId = RedeemCode(code, interaction.user.id);
		if (robloxId === undefined) {
			throw new UserError("That code is unknown or expired. Type /verify in game chat for a new one.");
		}

		await GrantAtLeast(robloxId, LUA_BLOCK_ID, 1).catch((err: unknown) => {
			if (!(err instanceof UserError)) throw err;
			throw new UserError(
				`Your account is linked, but the Lua Circuit could not be granted: ${err.message}\n` +
					"Type /verify in game chat for a new code to try again.",
			);
		});
		await RefreshPlayer(robloxId);
		await GrantAchievement(robloxId, "VERIFIED");

		const role = await EnsureRole(guild, LUA_VERIFIED_ROLE);
		const member = await guild.members.fetch(interaction.user.id).catch(() => null);
		if (role && member) await member.roles.add(role.id).catch(() => {});

		const name = (await LookupNames([robloxId]).catch(() => undefined))?.get(robloxId);
		await interaction.editReply({
			content: `**Linked** — your Discord account is now linked to __${name ?? "your Roblox account"}__ (${robloxId}), and it can place the Lua Circuit.`,
			allowedMentions: { parse: [] },
		});
	},
});
