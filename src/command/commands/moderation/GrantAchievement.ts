import { InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { targetedVerdict } from "@/game/Acks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";

export const GrantAchievement = new Command({
	name: "grant-achievement",
	description: "Complete an achievement for a Roblox user in whichever live game server they're in",
	permissions: Perms.Owner,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		user: userOption(),
		achievement: {
			string: {
				description: "Achievement id, e.g. LUA_CIRCUIT",
				required: true,
				maxLength: 64,
			},
		},
	},
	async execute(interaction) {
		const user = await resolveUser(interaction.options.getString("user", true));
		const achievementId = interaction.options.getString("achievement", true).toUpperCase();

		const command = createCommand("grantAchievement", { userId: user.id, achievementId });
		const verdict = targetedVerdict(await publishAndCollect(command));
		const who = `__${user.name}__ (${user.id})`;

		let content: string;
		switch (verdict.kind) {
			case "acted": {
				const { ack, outcome } = verdict;
				if (outcome === "Success") content = `**Granted** \`${achievementId}\` to ${who} on \`${ack.jobId}\`.`;
				else content = `**Failed** on \`${ack.jobId}\`: ${ack.response ?? "unknown error"}.`;
				break;
			}
			case "unconfirmed":
				content =
					`**Unconfirmed** — no server that answered had ${who}, but ${verdict.stale.length} are on an old ` +
					`build and couldn't be checked (${verdict.stale.map((a) => `\`${a.jobId}\``).join(", ")}).`;
				break;
			case "absent":
				content =
					`${who} is **not online** — ${verdict.answered} server(s) answered and none had them. ` +
					"The achievement can only be granted while they play.";
				break;
			case "silent":
				content =
					`**Nothing answered** within ${Config.probe.windowMs / 1000}s. Either no servers are up, or the ` +
					"live build predates `grantAchievement`.";
				break;
		}

		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
