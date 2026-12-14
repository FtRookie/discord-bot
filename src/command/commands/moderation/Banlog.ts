import { InteractionContextType } from "discord.js";
import { Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { getPlayerBan } from "@/game/Grants.ts";
import { expiryTimestamp, getRestriction, listBanLogs } from "@/game/OpenCloud.ts";
import { lookupNames, resolveUser } from "@/game/RobloxUsers.ts";
import { softBanLog } from "@/game/SoftBans.ts";
import { formatDuration, relativeTime } from "@/util/Time.ts";

export const Banlog = new Command({
	name: "banlog",
	description: "Show recent game moderation history for a user",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true, // carries the private moderation reason
	timeout: 15,
	options: {
		user: userOption({ description: "Filter by Roblox username or user ID", required: false }),
	},
	async execute(interaction) {
		const input = interaction.options.getString("user");
		const user = input ? await resolveUser(input) : undefined;

		const [restriction, softBan, { logs = [] }] = await Promise.all([
			user ? getRestriction(user.id) : Promise.resolve(undefined),
			user ? getPlayerBan(user.id) : Promise.resolve(false as const),
			listBanLogs(user?.id),
		]);
		const softLogs = softBanLog(user?.id, 10);

		const idOf = (path: string | undefined) => {
			const id = Number(path?.split("/")[1]);
			return Number.isInteger(id) && id > 0 ? id : undefined;
		};
		const ids = new Set<number>();
		for (const log of logs) {
			for (const path of [log.user, log.moderator?.robloxUser]) {
				const id = idOf(path);
				if (id !== undefined) ids.add(id);
			}
		}
		for (const log of softLogs) ids.add(log.userId);
		const names = await lookupNames([...ids]);
		const label = (path: string | undefined) => {
			const id = idOf(path);
			if (id === undefined) return "unknown user";
			const name = names.get(id);
			return name ? `**${name}** (${id})` : `user ${id}`;
		};

		const blocks: string[] = [];
		if (user) {
			const r = restriction?.gameJoinRestriction;
			const statuses = [
				...(r?.active
					? [
							`**banned** ${r.duration ? `for ${formatDuration(r.duration)}${expiryTimestamp(r) ? `, expires ${expiryTimestamp(r)}` : ""}` : "permanently"}`,
						]
					: []),
				...(softBan
					? [
							`**soft banned** from public servers ${softBan.until !== undefined ? `until <t:${Math.floor(softBan.until / 1000)}:R>` : "permanently"}`,
						]
					: []),
			];
			blocks.push(`**${user.name}** (${user.id}) is currently ${statuses.join(" and ") || "not banned"}.`);
		}
		if (logs.length === 0 && softLogs.length === 0) {
			blocks.push(user ? "No ban history for this user." : "No ban history in this game yet.");
		}
		const entries: { at: number; block: string }[] = [];
		for (const log of softLogs) {
			const details = [
				`by ${log.moderator} <t:${Math.floor(log.at / 1000)}:R>`,
				...(log.privateReason ? [`reason: ${log.privateReason}`] : []),
				...(log.displayReason ? [`Public reason: ${log.displayReason}`] : []),
			];
			const head = log.banned
				? `**Soft ban** — ${label(`users/${log.userId}`)} ${log.expiresAt !== undefined ? `until <t:${Math.floor(log.expiresAt / 1000)}:f>` : "permanently"}`
				: `**Soft unban** — ${label(`users/${log.userId}`)}`;
			entries.push({ at: log.at, block: `${head}\n> ${details.join("\n> ")}` });
		}
		for (const log of logs) {
			const moderator = log.moderator?.robloxUser
				? label(log.moderator.robloxUser)
				: log.moderator?.gameServerScript
					? "In-game"
					: "API key";
			const details = [
				`by ${moderator} ${relativeTime(log.createTime)}${log.place ? " (place-level)" : ""}`,
				...(log.privateReason ? [`reason: ${log.privateReason}`] : []),
				...(log.displayReason ? [`Public reason: ${log.displayReason}`] : []),
			];
			const head = log.active
				? `**Ban** — ${label(log.user)} for ${formatDuration(log.duration)}`
				: `**Unban** — ${label(log.user)}`;
			entries.push({ at: Date.parse(log.createTime ?? "") || 0, block: `${head}\n> ${details.join("\n> ")}` });
		}
		entries.sort((a, b) => b.at - a.at);
		for (const entry of entries) blocks.push(entry.block);

		let content = "";
		let kept = 0;
		for (const block of blocks) {
			const next = content ? `${content}\n${block}` : block;
			if (next.length > 1950) break; // Discord's 2000, less room for the "… and N more" line
			content = next;
			kept++;
		}
		const hidden = blocks.length - kept;
		await interaction.editReply({
			content: hidden > 0 ? `${content}\n… and ${hidden} more` : content,
			allowedMentions: { parse: [] },
		});
	},
});
