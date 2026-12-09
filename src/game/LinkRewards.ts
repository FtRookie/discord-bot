import type { Guild } from "discord.js";
import { ensureRole, VERIFIED_ROLE } from "@/discord/Permissions.ts";
import { grantAchievement, grantAtLeast, LUA_BLOCK_ID, refreshPlayer } from "@/game/Grants.ts";
import { UserError } from "@/util/Errors.ts";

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
