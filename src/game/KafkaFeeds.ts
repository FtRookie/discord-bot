import { type Client, EmbedBuilder } from "discord.js";
import { clip, LogColor } from "@/discord/Log.ts";
import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";
import { db } from "@/util/Database.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS kafka_feeds (
		channelId TEXT NOT NULL,
		topic TEXT NOT NULL,
		PRIMARY KEY (channelId, topic)
	);
`);

/** Every topic the bot may read, less game.account_link (codes are secret until used) and its own bot.command */
export const FEED_TOPICS = [
	"game.player_report",
	"game.player_ban",
	"game.player_unban",
	"game.player_kick",
	"game.anticheat",
	"game.malformed_remote",
	"game.chat",
	"game.block_content.image",
	"game.block_content.sound",
	"game.block_content.speech",
	"game.block_content.loud",
	"game.bug_report",
	"game.error",
	"game.server_lifecycle",
	"game.server_stats",
	"game.command_execution",
	"game.join_leave",
	"game.slot_op",
	"game.save_export",
	"game.save_import",
	"game.tutorial",
	"game.survey",
	"game.donation",
	"game.purchase_prompt",
	"game.publish",
] as const;

const COLORS: Record<string, number> = {
	"game.player_ban": LogColor.Ban,
	"game.player_kick": LogColor.Remove,
	"game.player_unban": LogColor.Lift,
	"game.player_report": LogColor.Warning,
	"game.anticheat": LogColor.Alert,
	"game.malformed_remote": LogColor.Alert,
	"game.error": LogColor.Failed,
};
const FLUSH_MS = 2_000; // Discord allows about 5 messages per 5 s per channel
const MAX_QUEUED = 200;
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const MESSAGE_EMBED_CHARS = 6_000; // Discord's cap across all embeds of one message

let client: Client | undefined;
const subscribed = new Set<string>();
const queues = new Map<string, { envelopes: KafkaEnvelope[]; dropped: number }>();

const channelsFor = (topic: string) =>
	(db.query(`SELECT channelId FROM kafka_feeds WHERE topic = ?`).all(topic) as { channelId: string }[]).map(
		(r) => r.channelId,
	);

function enqueue(envelope: KafkaEnvelope): void {
	for (const channelId of channelsFor(envelope.topic)) {
		const queue = queues.get(channelId) ?? { envelopes: [], dropped: 0 };
		queues.set(channelId, queue);
		queue.envelopes.push(envelope);
		if (queue.envelopes.length > MAX_QUEUED) {
			queue.envelopes.shift();
			queue.dropped++;
		}
	}
}

function follow(topic: string): void {
	if (subscribed.has(topic)) return;
	subscribed.add(topic);
	kafkaSubscribe([topic], enqueue);
}

/** False if the channel already had it */
export function subscribeFeed(channelId: string, topic: string): boolean {
	const added = db.query(`INSERT OR IGNORE INTO kafka_feeds (channelId, topic) VALUES (?, ?)`).run(channelId, topic);
	follow(topic);
	return added.changes > 0;
}

/** False if the channel didn't have it */
export function unsubscribeFeed(channelId: string, topic: string): boolean {
	return db.query(`DELETE FROM kafka_feeds WHERE channelId = ? AND topic = ?`).run(channelId, topic).changes > 0;
}

/** One message as an embed: its payload as indented JSON, the sending server and when it happened */
export function feedEmbed(envelope: KafkaEnvelope): EmbedBuilder {
	// a zero-width space between backticks, so no ``` inside the payload can close the code block
	const json = JSON.stringify(envelope.data ?? null, null, 2).replace(/`(?=`)/g, `\`${ZERO_WIDTH_SPACE}`);
	const embed = new EmbedBuilder()
		.setColor(COLORS[envelope.topic] ?? LogColor.Info)
		.setTitle(envelope.topic)
		.setDescription(`\`\`\`json\n${clip(json, 4000)}\n\`\`\``)
		.setTimestamp(envelope.at);
	if (envelope.server) embed.setFooter({ text: `${envelope.server.jobId} · v${envelope.server.placeVersion}` });
	return embed;
}

const embedChars = (embed: EmbedBuilder) =>
	(embed.data.title?.length ?? 0) + (embed.data.description?.length ?? 0) + (embed.data.footer?.text.length ?? 0);

async function flush(channelId: string, queue: { envelopes: KafkaEnvelope[]; dropped: number }): Promise<void> {
	const embeds: EmbedBuilder[] = [];
	let chars = 0;
	while (embeds.length < 10 && queue.envelopes[0]) {
		const embed = feedEmbed(queue.envelopes[0]);
		if (embeds.length > 0 && chars + embedChars(embed) > MESSAGE_EMBED_CHARS) break;
		chars += embedChars(embed);
		embeds.push(embed);
		queue.envelopes.shift();
	}
	const dropped = queue.dropped;
	queue.dropped = 0;

	const channel = await client?.channels.fetch(channelId).catch(() => null);
	if (!channel?.isSendable()) {
		console.error(`[kafka feed] ${channelId} is gone or not sendable; dropping ${embeds.length} message(s)`);
		return;
	}
	await channel
		.send({
			content: dropped > 0 ? `-# ${dropped} earlier message(s) skipped, too many to post` : undefined,
			embeds,
			allowedMentions: { parse: [] },
		})
		.catch((err) => console.error(`[kafka feed] posting to ${channelId} failed:`, err));
}

export function startKafkaFeeds(c: Client): void {
	client = c;
	const topics = db.query(`SELECT DISTINCT topic FROM kafka_feeds`).all() as { topic: string }[];
	for (const { topic } of topics) follow(topic);

	let flushing = false;
	setInterval(async () => {
		if (flushing) return;
		flushing = true;
		try {
			await Promise.all(
				[...queues].filter(([, q]) => q.envelopes.length > 0).map(([channelId, q]) => flush(channelId, q)),
			);
		} finally {
			flushing = false;
		}
	}, FLUSH_MS);
}
