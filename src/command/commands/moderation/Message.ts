import { InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { targetedVerdict } from "@/game/Acks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";
import { blockedWord, screen } from "@/util/Filter.ts";

export const Message = new Command({
	name: "message",
	description: "Show a Roblox user a message popup in whichever live game server they're in",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		user: userOption(),
		text: {
			string: {
				description: "Shown to the player in a popup they cannot close for 10 seconds",
				required: true,
				maxLength: 400,
			},
		},
	},
	async execute(interaction) {
		const text = interaction.options.getString("text", true).trim();
		if (!text) throw new UserError("The message is empty.");
		const hit = screen(text);
		if (hit) throw blockedWord(hit, "the message");

		const user = await resolveUser(interaction.options.getString("user", true));

		const command = createCommand("message", { userId: user.id, text });
		const verdict = targetedVerdict(await publishAndCollect(command));
		const who = `__${user.name}__ (${user.id})`;

		let content: string;
		switch (verdict.kind) {
			case "acted": {
				const { ack, outcome } = verdict;
				if (outcome === "Success")
					content = `**Messaged** ${who} on \`${ack.jobId}\` (${ack.kind ?? "unknown"}).`;
				else content = `**Errored** messaging ${who} on \`${ack.jobId}\`: ${ack.response ?? "unknown error"}.`;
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
					"live build predates `message`.";
				break;
		}

		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
