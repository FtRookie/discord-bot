import { InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { targetedVerdict } from "@/game/Acks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";

// the admin panel's slider: its default, and the game's own cap
const DEFAULT_SPEED = 150;
const MAX_SPEED = 1000;

export const Fling = new Command({
	name: "fling",
	description: "Throw a Roblox user into the air in whichever live game server they're in",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		user: userOption(),
		speed: {
			integer: { description: `Studs per second, default ${DEFAULT_SPEED}`, min: 10, max: MAX_SPEED },
		},
	},
	async execute(interaction) {
		const user = await resolveUser(interaction.options.getString("user", true));
		const speed = interaction.options.getInteger("speed") ?? DEFAULT_SPEED;

		const command = createCommand("fling", { userId: user.id, speed });
		const verdict = targetedVerdict(await publishAndCollect(command));
		const who = `__${user.name}__ (${user.id})`;

		let content: string;
		switch (verdict.kind) {
			case "acted": {
				const { ack, outcome } = verdict;
				if (outcome === "Success")
					content = `**Flung** ${who} at ${speed} studs/s on \`${ack.jobId}\` (${ack.kind ?? "unknown"}).`;
				else if (outcome === "Refused")
					content = `**Refused** — ${ack.response === "staff" ? `${who} is staff` : `${who} has no character right now`}.`;
				else content = `**Errored** flinging ${who} on \`${ack.jobId}\`: ${ack.response ?? "unknown error"}.`;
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
					"live build predates `fling`.";
				break;
		}

		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
