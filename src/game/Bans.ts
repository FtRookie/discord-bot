import { Config } from "@/Config.ts";
import { Perms, permsOf } from "@/discord/Permissions.ts";
import { linkByRoblox } from "@/game/AccountLinks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { refreshPlayer, setPlayerBan } from "@/game/Grants.ts";
import { expiryTimestamp, updateRestriction } from "@/game/OpenCloud.ts";
import type { RobloxUser } from "@/game/RobloxUsers.ts";
import { recordSoftBan } from "@/game/SoftBans.ts";
import { UserError } from "@/util/Errors.ts";
import { formatDuration } from "@/util/Time.ts";

export type BanRequest = {
	user: RobloxUser;
	/** omitted for a permanent ban */
	seconds?: number;
	reason?: string | null;
	displayReason?: string | null;
	/** public servers only, kept in the database; otherwise a full ban through Open Cloud */
	soft: boolean;
	audit: string;
};

/** By the Discord account they linked; the game itself knows the rest, and answers for the ones online */
function isStaff(robloxId: number): boolean {
	if (Config.detect.trusted.includes(robloxId)) return true;
	const link = linkByRoblox(robloxId);
	return link !== undefined && (permsOf(link.discordId) & (Perms.Moderate | Perms.Owner)) !== 0;
}

const refuseStaff = (user: RobloxUser) => new UserError(`${user.name} (${user.id}) is staff and can't be banned.`);

/** Bans the player as /ban does; the reply to post, which may be public, so the private reason stays in /banlog */
export async function banPlayer({ user, seconds, reason, displayReason, soft, audit }: BanRequest): Promise<string> {
	if (isStaff(user.id)) throw refuseStaff(user);

	if (soft) {
		const until = seconds !== undefined ? Date.now() + seconds * 1000 : undefined;
		await setPlayerBan(user.id, {
			reason: displayReason ?? "",
			...(until !== undefined ? { until } : {}),
			soft: true,
		});
		await refreshPlayer(user.id);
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
		return lines.join("\n");
	}

	// struck before the ban removes them, so the server still sees them; a failure never blocks the ban
	const acks = await publishAndCollect(createCommand("smite", { userId: user.id })).catch((err) => {
		console.error(`[ban] smite before banning ${user.id} failed:`, err);
		return [];
	});
	if (acks.some((ack) => ack.outcome === "Refused" && ack.response === "staff")) throw refuseStaff(user);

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
	return lines.join("\n");
}
