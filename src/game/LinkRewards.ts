import type { Guild } from "discord.js";
import { ensureRole, VERIFIED_ROLE } from "@/discord/Permissions.ts";
import {
	assertCanLink,
	linkAccount,
	linksByDiscord,
	MAX_LINKS,
	normalizeCode,
	returnCode,
	takeCode,
} from "@/game/AccountLinks.ts";
import { grantAchievement } from "@/game/Grants.ts";
import { lookupNames } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";

/** Redeems a code from the game's /verify for `discordId` and rewards the link; the reply to show them, or a UserError */
export async function verifyWithCode(guild: Guild, discordId: string, input: string): Promise<string> {
	const code = normalizeCode(input);
	if (!code)
		throw new UserError("That isn't a code. It looks like `ABCD-1234`: type /verify in game chat to get one.");

	const entry = takeCode(code);
	if (!entry) throw new UserError("That code is unknown or expired. Type /verify in game chat for a new one.");

	const { robloxId } = entry;
	try {
		await linkVerified(guild, discordId, robloxId, "You must be online in game to verify.");
	} catch (err) {
		returnCode(code, entry);
		throw err;
	}

	const name = (await lookupNames([robloxId]).catch(() => undefined))?.get(robloxId);
	const count = linksByDiscord(discordId).length;
	return (
		`**Linked** — your Discord account is now linked to __${name ?? "your Roblox account"}__ (${robloxId}), and it can place the Lua Circuit.` +
		`\n-# ${count} of ${MAX_LINKS} Roblox accounts linked. Run /verify again with another account's code to add it.`
	);
}

/** Links once a game server grants VERIFIED (it unlocks the Lua Circuit), else throws `offline`; adds the Verified role */
export async function linkVerified(guild: Guild, discordId: string, robloxId: number, offline: string): Promise<void> {
	assertCanLink(discordId, robloxId);
	if (!(await grantAchievement(robloxId, "VERIFIED"))) throw new UserError(offline);
	linkAccount(discordId, robloxId);

	const role = await ensureRole(guild, VERIFIED_ROLE);
	const member = await guild.members.fetch(discordId).catch(() => null);
	if (role && member) await member.roles.add(role.id).catch(() => {});
}
