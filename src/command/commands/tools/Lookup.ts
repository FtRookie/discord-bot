import { InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { when } from "@/discord/Log.ts";
import { can, Perms } from "@/discord/Permissions.ts";
import { type AccountLink, linkByRoblox, linksByDiscord } from "@/game/AccountLinks.ts";
import { type RobloxUser, resolveUser } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";
import { RateWindow } from "@/util/RateLimit.ts";

const lookups = new RateWindow(Config.lookup.windowMs);

// which Discord account is whose Roblox account is staff knowledge, so anyone else sees only the name lookup
const seesLinks = (userId: string) => can(userId, Perms.Moderate) || can(userId, Perms.Inspect);

const robloxLine = (user: RobloxUser) =>
	`**${user.name}**${user.displayName && user.displayName !== user.name ? ` (aka ${user.displayName})` : ""}, user ID \`${user.id}\``;

const since = (link: AccountLink) => `linked ${when(link.linkedAt, "R")}`;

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

		let content: string;
		if (!member) {
			if (!input) throw new UserError("Give a member, or a Roblox username or user ID.");
			const user = await resolveUser(input);
			content = robloxLine(user);
			if (seesLinks(caller)) {
				const link = linkByRoblox(user.id);
				content += link
					? `\nLinked to <@${link.discordId}> (\`${link.discordId}\`), ${since(link)}.`
					: "\nNot linked to a Discord account.";
			}
		} else {
			if (!seesLinks(caller)) throw new UserError("Only staff can look up account links.");
			const links = linksByDiscord(member.id);
			if (links.length === 0) {
				content = `<@${member.id}> has not linked a Roblox account.`;
			} else {
				// the name is optional, so a Roblox outage still shows the ID
				const lines = await Promise.all(
					links.map(async (link) => {
						const user = await resolveUser(String(link.robloxId)).catch(() => undefined);
						return `- ${user ? robloxLine(user) : `user ID \`${link.robloxId}\``}, ${since(link)}`;
					}),
				);
				content = `<@${member.id}> linked ${links.length} Roblox account(s):\n${lines.join("\n")}`;
			}
		}
		await interaction.editReply({ content, allowedMentions: { parse: [] } });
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
