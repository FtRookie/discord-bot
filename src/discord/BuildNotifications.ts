import { type Client, Events, type Message } from "discord.js";
import { Config } from "../Config.ts";

function isBuildSuccess(message: Message): boolean {
	if (message.author.id !== Config.discord.githubWebhookId) return false; // only the GitHub webhook's posts
	// status is in the embed title ("[overengineered] build success on main"); failures and pushes never match
	return message.embeds.some((embed) => {
		const title = (embed.title ?? "").toLowerCase();
		return title.includes("success") && !title.includes("fail");
	});
}

function deleteIfSuccess(message: Message): void {
	if (message.channelId === Config.discord.buildChannelId && isBuildSuccess(message)) {
		void message.delete().catch(() => {});
	}
}

export function startBuildNotifications(client: Client): void {
	client.on(Events.MessageCreate, deleteIfSuccess);
	void sweep(client); // a deploy restarts the bot, so its success message usually lands while the bot is down
}

async function sweep(client: Client): Promise<void> {
	try {
		const channel = await client.channels.fetch(Config.discord.buildChannelId);
		if (!channel?.isTextBased()) return;
		const recent = await channel.messages.fetch({ limit: 100 });
		for (const message of recent.values()) {
			if (isBuildSuccess(message)) await message.delete().catch(() => {});
		}
	} catch (err) {
		console.error("[build] sweep failed:", err);
	}
}
