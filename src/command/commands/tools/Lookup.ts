import { InteractionContextType } from "discord.js";
import { Config } from "../../../Config.ts";
import { when } from "../../../discord/Log.ts";
import { can, Perms } from "../../../discord/Permissions.ts";
import { type AccountLink, linkByDiscord, linkByRoblox } from "../../../game/AccountLinks.ts";
import { type RobloxUser, resolveUser } from "../../../game/RobloxUsers.ts";
import { UserError } from "../../../util/Errors.ts";
import { RateWindow } from "../../../util/RateLimit.ts";
import { Command, userOption } from "../../Command.ts";

const lookups = new RateWindow(Config.lookup.windowMs);

// which Discord account is whose Roblox account is staff knowledge, so anyone else sees only the name lookup
const seesLinks = (userId: string) => can(userId, Perms.Moderate) || can(userId, Perms.Inspect);

const robloxLine = (user: RobloxUser) =>
	`**${user.name}**${user.displayName && user.displayName !== user.name ? ` (aka ${user.displayName})` : ""}, user ID \`${user.id}\``;

const since = (link: AccountLink) => `linked ${when(link.linkedAt, "R")}`;

export const Lookup = new Command({
	name: "lookup",
	description: "Look up a Roblox account, and for staff the Discord account linked to it",
	contexts: InteractionContextType.Guild,
	permissions: Perms.None,
	ephemeral: true,
	subcommands: {
		roblox: {
			description: "A Roblox user's name and ID, and for staff their linked Discord account",
			options: { user: userOption({ description: "Roblox username or user ID" }) },
		},
		discord: {
			description: "The Roblox account a Discord member linked with /verify (staff only)",
			options: { member: { member: { description: "Discord member", required: true } } },
		},
	},
	async execute(interaction) {
		const caller = interaction.user.id;
		if (!can(caller, Perms.Unlimited)) rateLimit(caller);

		let content: string;
		if (interaction.options.getSubcommand() === "roblox") {
			const user = await resolveUser(interaction.options.getString("user", true));
			content = robloxLine(user);
			if (seesLinks(caller)) {
				const link = linkByRoblox(user.id);
				content += link
					? `\nLinked to <@${link.discordId}> (\`${link.discordId}\`), ${since(link)}.`
					: "\nNot linked to a Discord account.";
			}
		} else {
			if (!seesLinks(caller)) throw new UserError("Only staff can look up account links.");
			const member = interaction.options.getUser("member", true);
			const link = linkByDiscord(member.id);
			if (!link) {
				content = `<@${member.id}> has not linked a Roblox account.`;
			} else {
				// the link stands on its own; the name is only decoration, so a Roblox outage still shows the ID
				const user = await resolveUser(String(link.robloxId)).catch(() => undefined);
				content = `<@${member.id}> → ${user ? robloxLine(user) : `user ID \`${link.robloxId}\``}, ${since(link)}.`;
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
