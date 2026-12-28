import { type APIEmbedField, EmbedBuilder, InteractionContextType, type User } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { LogColor, when } from "@/discord/Log.ts";
import { can, Perms } from "@/discord/Permissions.ts";
import { type AccountLink, linkByRoblox, linksByDiscord } from "@/game/AccountLinks.ts";
import { serverKind } from "@/game/Acks.ts";
import { donatorSince } from "@/game/Donators.ts";
import { getPlayerBan } from "@/game/Grants.ts";
import { expiryTimestamp, getRestriction } from "@/game/OpenCloud.ts";
import { lastSeen, minutesPlayed, onlineNow } from "@/game/PlayerSessions.ts";
import { accountCreated, avatarUrl, type RobloxUser, resolveUser } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";
import { RateWindow } from "@/util/RateLimit.ts";
import { formatDuration } from "@/util/Time.ts";

const lookups = new RateWindow(Config.lookup.windowMs);

// which Discord account is whose Roblox account is staff knowledge, so anyone else sees only the name lookup
const seesLinks = (userId: string) => can(userId, Perms.Moderate) || can(userId, Perms.Inspect);

const ONLINE_COLOR = 0x57f287;
const PLAYTIME_DAYS = 30;
const REASON_CHARS = 1000; // Discord's cap on an embed field value is 1,024

const profileUrl = (id: number) => `https://www.roblox.com/users/${id}/profile`;
// the ID stays plain code, not link text, so a phone can copy it; the link sits beside it
const idAndProfile = (id: number) => `\`${id}\` · [Profile](${profileUrl(id)})`;
const shownName = (user: RobloxUser) =>
	user.displayName && user.displayName !== user.name ? `${user.displayName} (@${user.name})` : user.name;
const field = (name: string, value: string, inline = true): APIEmbedField => ({ name, value, inline });

function playtime(robloxId: number): string {
	const minutes = minutesPlayed(robloxId, Date.now() - PLAYTIME_DAYS * 24 * 60 * 60_000);
	return minutes < 60 ? `${Math.round(minutes)} min` : `${(minutes / 60).toFixed(minutes < 600 ? 1 : 0)} h`;
}

type Ban = { title: string; until: string; reason?: string };

// either ban in force, Open Cloud's first; nothing when neither is, or when neither can be read
async function banOf(robloxId: number): Promise<Ban | undefined> {
	const [restriction, playerBan] = await Promise.all([
		getRestriction(robloxId).catch(() => undefined),
		getPlayerBan(robloxId).catch(() => false as const),
	]);
	const cloud = restriction?.gameJoinRestriction;
	if (cloud?.active) {
		const until = cloud.duration
			? `Until ${expiryTimestamp(cloud) ?? formatDuration(cloud.duration)}`
			: "Permanently";
		return { title: "Banned", until, reason: cloud.privateReason ?? cloud.displayReason };
	}
	if (!playerBan) return undefined;
	return {
		title: playerBan.soft ? "Soft-banned in the database" : "Banned in the database",
		until: playerBan.until ? `Until ${when(playerBan.until, "R")}` : "Permanently",
		reason: playerBan.reason,
	};
}

// where a player is is staff knowledge too: a JobId is enough to join them
function presenceFields(robloxId: number): { online: boolean; fields: APIEmbedField[] } {
	const online = onlineNow(robloxId);
	if (online) {
		const kind = serverKind(online.jobId);
		return {
			online: true,
			fields: [
				field("Online", `Yes, since ${when(online.since, "R")}`),
				field("Server", `\`${online.jobId}\`${kind ? `\n${kind}` : ""}`),
			],
		};
	}
	const seen = lastSeen(robloxId);
	return {
		online: false,
		fields: [field("Online", seen === undefined ? "No, never seen in game" : `No, last seen ${when(seen, "R")}`)],
	};
}

async function userEmbed(user: RobloxUser, staff: boolean): Promise<EmbedBuilder> {
	const [created, avatar, ban] = await Promise.all([
		accountCreated(user.id),
		avatarUrl(user.id),
		staff ? banOf(user.id) : Promise.resolve(undefined),
	]);
	const embed = new EmbedBuilder()
		.setTitle(shownName(user))
		.setURL(profileUrl(user.id))
		.setColor(LogColor.Info)
		.addFields(field("User ID", idAndProfile(user.id)));
	if (avatar) embed.setThumbnail(avatar);
	if (created !== undefined) embed.addFields(field("Account made", when(created, "R")));
	const donated = donatorSince(user.id);
	if (donated !== undefined) embed.addFields(field("Donator", `Since ${when(donated, "R")}`));
	if (!staff) return embed;

	const link = linkByRoblox(user.id);
	embed.addFields(field("Discord", link ? `<@${link.discordId}>\n${linkedAt(link)}` : "Not linked"));
	const presence = presenceFields(user.id);
	embed.addFields(...presence.fields, field(`Played (${PLAYTIME_DAYS} days)`, playtime(user.id)));
	if (presence.online) embed.setColor(ONLINE_COLOR);
	if (ban) {
		embed.addFields(
			field(ban.title, `${ban.until}${ban.reason ? `\n${ban.reason.slice(0, REASON_CHARS)}` : ""}`, false),
		);
		embed.setColor(LogColor.Ban);
	}
	return embed;
}

const linkedAt = (link: AccountLink) => `linked ${when(link.linkedAt, "R")}`;

async function memberEmbed(member: User): Promise<EmbedBuilder> {
	const links = linksByDiscord(member.id);
	const embed = new EmbedBuilder()
		.setAuthor({ name: member.displayName, iconURL: member.displayAvatarURL() })
		.setColor(LogColor.Info);
	if (links.length === 0) return embed.setDescription(`<@${member.id}> has not linked a Roblox account.`);

	// the name is optional, so a Roblox outage still shows the ID
	const fields = await Promise.all(
		links.map(async (link) => {
			const user = await resolveUser(String(link.robloxId)).catch(() => undefined);
			const online = onlineNow(link.robloxId);
			const where = online ? `\nOnline on \`${online.jobId}\`` : "";
			return field(
				user ? shownName(user) : String(link.robloxId),
				`${idAndProfile(link.robloxId)} · ${linkedAt(link)}${donatorSince(link.robloxId) === undefined ? "" : " · donator"}${where}`,
				false,
			);
		}),
	);
	if (links.some((link) => onlineNow(link.robloxId))) embed.setColor(ONLINE_COLOR);
	return embed.setDescription(`<@${member.id}> linked ${links.length} Roblox account(s)`).addFields(fields);
}

export const Lookup = new Command({
	name: "lookup",
	description: "Look up a Roblox account by username or ID, or (staff) the ones a member linked",
	contexts: InteractionContextType.Guild,
	permissions: Perms.None,
	ephemeral: true,
	// one or the other: Discord has no way to require exactly one of two options
	options: {
		member: { member: { description: "A Discord member, for the Roblox accounts they linked (staff only)" } },
		user: userOption({ description: "A Roblox username or user ID", required: false }),
	},
	async execute(interaction) {
		const caller = interaction.user.id;
		const member = interaction.options.getUser("member");
		const input = interaction.options.getString("user");
		if (member && input) throw new UserError("Give a member or a Roblox user, not both.");
		if (!can(caller, Perms.Unlimited)) rateLimit(caller);

		let embed: EmbedBuilder;
		if (!member) {
			if (!input) throw new UserError("Give a member, or a Roblox username or user ID.");
			embed = await userEmbed(await resolveUser(input), seesLinks(caller));
		} else {
			if (!seesLinks(caller)) throw new UserError("Only staff can look up account links.");
			embed = await memberEmbed(member);
		}
		await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
	},
});

function rateLimit(userId: string): void {
	const { count, retryAfterMs } = lookups.peek(userId);
	if (count >= Config.lookup.maxLookups) {
		const wait = Math.ceil(retryAfterMs / 1000);
		throw new UserError(`Slow down — ${Config.lookup.maxLookups} lookups per minute. Try again in ${wait}s.`);
	}
	lookups.hit(userId);
}
