import type { Guild } from "discord.js";
import { ensureRole, VERIFIED_ROLE } from "@/discord/Permissions.ts";
import { linksByDiscord, MAX_LINKS, normalizeCode, redeemCode } from "@/game/AccountLinks.ts";
import { grantAchievement, grantAtLeast, LUA_BLOCK_ID, refreshPlayer } from "@/game/Grants.ts";
import { lookupNames } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";

/** Redeems a code from the game's /verify for `discordId` and rewards the link; the reply to show them, or a UserError */
export async function verifyWithCode(guild: Guild, discordId: string, input: string): Promise<string> {
	const code = normalizeCode(input);
	if (!code)
		throw new UserError("That isn't a code. It looks like `ABCD-1234`: type /verify in game chat to get one.");

	const robloxId = redeemCode(code, discordId);
	if (robloxId === undefined)
		throw new UserError("That code is unknown or expired. Type /verify in game chat for a new one.");

	await rewardLink(
		guild,
		discordId,
		robloxId,
		"Your account is linked, but the Lua Circuit could not be granted",
		"\nType /verify in game chat for a new code to try again.",
	);

	const name = (await lookupNames([robloxId]).catch(() => undefined))?.get(robloxId);
	const count = linksByDiscord(discordId).length;
	return (
		`**Linked** — your Discord account is now linked to __${name ?? "your Roblox account"}__ (${robloxId}), and it can place the Lua Circuit.` +
		`\n-# ${count} of ${MAX_LINKS} Roblox accounts linked. Run /verify again with another account's code to add it.`
	);
}

/** What a new link brings: the Lua Circuit, the VERIFIED achievement and the Verified role; `failed` heads a grant error */
export async function rewardLink(
	guild: Guild,
	discordId: string,
	robloxId: number,
	failed: string,
	retry = "",
): Promise<void> {
	await grantAtLeast(robloxId, LUA_BLOCK_ID, 1).catch((err: unknown) => {
		if (!(err instanceof UserError)) throw err;
		throw new UserError(`${failed}: ${err.message}${retry}`);
	});
	await refreshPlayer(robloxId);
	await grantAchievement(robloxId, "VERIFIED");

	const role = await ensureRole(guild, VERIFIED_ROLE);
	const member = await guild.members.fetch(discordId).catch(() => null);
	if (role && member) await member.roles.add(role.id).catch(() => {});
}
