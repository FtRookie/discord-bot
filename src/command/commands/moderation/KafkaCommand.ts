import { InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { kafkaEnabled } from "@/game/Kafka.ts";
import { FEED_TOPICS, haltedReason, subscribeFeed, unsubscribeFeed } from "@/game/KafkaFeeds.ts";

const topicChoices = Object.fromEntries(FEED_TOPICS.map((topic) => [topic, topic]));
const options = {
	channel: { channel: { description: "The channel to post to", required: true } },
	topic: { string: { description: "The Kafka topic", required: true, choices: topicChoices } },
} as const;

export const KafkaCommand = new Command({
	name: "kafka",
	description: "Post every message of a Kafka topic to a channel",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	subcommands: {
		subscribe: { description: "Post a topic's messages to a channel as they arrive", options },
		unsubscribe: { description: "Stop posting a topic to a channel", options },
	},
	async execute(interaction) {
		const channel = interaction.options.getChannel("channel", true);
		const topic = interaction.options.getString("topic", true);
		let content: string;
		if (interaction.options.getSubcommand() === "subscribe") {
			content = subscribeFeed(channel.id, topic)
				? `Posting \`${topic}\` to <#${channel.id}>.`
				: `<#${channel.id}> already gets \`${topic}\`.`;
			if (!kafkaEnabled()) content += "\n-# KAFKA_TOKEN isn't set, so nothing will arrive until it is.";
			const halted = haltedReason(topic);
			if (halted)
				content += `\n-# Halted until the bot is updated: its messages no longer match (\`${halted}\`).`;
		} else {
			content = unsubscribeFeed(channel.id, topic)
				? `Stopped posting \`${topic}\` to <#${channel.id}>.`
				: `<#${channel.id}> wasn't getting \`${topic}\`.`;
		}
		await interaction.editReply({ content, allowedMentions: { parse: [] } });
	},
});
