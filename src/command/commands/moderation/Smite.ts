import { InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { targetedVerdict } from "@/game/Acks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";

export const Smite = new Command({
	name: "smite",
	description: "Strike a Roblox user with lightning in whichever live game server they're in",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		user: userOption(),
	},
	async execute(interaction) {
		const user = await resolveUser(interaction.options.getString("user", true));

		const command = createCommand("smite", { userId: user.id });
		const verdict = targetedVerdict(await publishAndCollect(command));
		const who = `__${user.name}__ (${user.id})`;

		let content: string;
		switch (verdict.kind) {
			case "acted": {
				const { ack, outcome } = verdict;
				if (outcome === "Success") content = `**Smote** ${who} on \`${ack.jobId}\` (${ack.kind ?? "unknown"}).`;
				else if (outcome === "Refused") content = `**Refused** — ${who} has no character to strike right now.`;
				else content = `**Errored** smiting ${who} on \`${ack.jobId}\`: ${ack.response ?? "unknown error"}.`;
				break;
			}
			case "unconfirmed":
				content =
					`**Unconfirmed** — no server that answered had ${who}, but ${verdict.stale.length} are on an old ` +
					`build and couldn't be checked (${verdict.stale.map((a) => `\`${a.jobId}\``).join(", ")}).`;
				break;
			case "absent":
				content = `${who} is **not online** — ${verdict.answered} server(s) answered and none had them.`;
				break;
			case "silent":
				content =
					`**Nothing answered** within ${Config.probe.windowMs / 1000}s. Either no servers are up, or the ` +
					"live build predates `smite`.";
				break;
		}

		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
