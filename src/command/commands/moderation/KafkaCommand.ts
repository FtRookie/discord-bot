import { ChannelType, InteractionContextType } from "discord.js";
import { Command } from "@/command/Command.ts";
import { Perms } from "@/discord/Permissions.ts";
import { GALLERY_TAGS } from "@/game/FeedFormats.ts";
import { addTags, adoptForum } from "@/game/FeedForums.ts";
import { kafkaEnabled } from "@/game/Kafka.ts";
import {
	backfillGallery,
	FEED_TOPICS,
	haltedReason,
	postPerMessage,
	subscribeFeed,
	unsubscribeFeed,
} from "@/game/KafkaFeeds.ts";
import { UserError } from "@/util/Errors.ts";

const topicChoices = Object.fromEntries(FEED_TOPICS.map((topic) => [topic, topic]));
const options = {
	channel: {
		channel: {
			description: "A forum gets a post per server; per message for bug reports, surveys and gallery forums",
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
	},
	async execute(interaction) {
		const channel = await interaction.guild?.channels.fetch(interaction.options.getChannel("channel", true).id);
		if (!channel) throw new UserError("That channel is gone.");
		const topic = interaction.options.getString("topic", true);

		let content: string;
		if (interaction.options.getSubcommand() === "subscribe") {
			const forum = channel.type === ChannelType.GuildForum;
			if (forum) await adoptForum(channel);
			const perMessage = forum && postPerMessage(channel.id, topic);
			const shape = !forum ? "" : perMessage ? ", a post per message" : ", a post per game server";
			content = subscribeFeed(channel.id, topic)
				? `Posting \`${topic}\` to <#${channel.id}>${shape}.`
				: `<#${channel.id}> already gets \`${topic}\`${shape}.`;
			if (perMessage) {
				await addTags(channel, GALLERY_TAGS[topic] ?? []);
				content += await backfillGallery(channel.id, topic).then(
					(n) => (n > 0 ? `\nPosting ${n} earlier message(s) that Kafka still holds, oldest first.` : ""),
					(err) => {
						console.error(`[kafka] backfilling ${topic} into ${channel.id} failed:`, err);
						return "\n-# Couldn't read the earlier messages from Kafka; only new ones will be posted.";
					},
				);
			}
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
