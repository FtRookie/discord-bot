import { ChannelType, InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { adoptForum } from "@/game/FeedForums.ts";
import { kafkaEnabled } from "@/game/Kafka.ts";
import { FEED_TOPICS, feedForumFrom, haltedReason, subscribeFeed, unsubscribeFeed } from "@/game/KafkaFeeds.ts";
import { UserError } from "@/util/Errors.ts";

const topicChoices = Object.fromEntries(FEED_TOPICS.map((topic) => [topic, topic]));
const options = {
	channel: {
		channel: {
			description: "The channel to post to; a forum gets one post per server",
			required: true,
			forums: true,
		},
	},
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
		forum: {
			description: "Recreate a feed channel as a list forum with one post per game server",
			options: { channel: { channel: { description: "The text channel to recreate", required: true } } },
		},
	},
	async execute(interaction) {
		const channel = await interaction.guild?.channels.fetch(interaction.options.getChannel("channel", true).id);
		if (!channel) throw new UserError("That channel is gone.");
		const subcommand = interaction.options.getSubcommand();

		if (subcommand === "forum") {
			if (channel.type !== ChannelType.GuildText) throw new UserError("Pick a text channel.");
			const forum = await feedForumFrom(channel);
			await interaction.editReply({
				content:
					`Created <#${forum.id}>, which now gets <#${channel.id}>'s feeds with a post per server. ` +
					`Delete <#${channel.id}> when you no longer need it.`,
				allowedMentions: { parse: [] },
			});
			return;
		}

		const topic = interaction.options.getString("topic", true);
		let content: string;
		if (subcommand === "subscribe") {
			if (channel.type === ChannelType.GuildForum) await adoptForum(channel);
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
