import type { Client, EmbedBuilder } from "discord.js";
import { clip } from "@/discord/Log.ts";
import { chatLine, type FeedLookups, feedEmbed, imageIdOf, userIdsOf } from "@/game/FeedFormats.ts";
import { checkPayload } from "@/game/FeedSchemas.ts";
import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";
import { lookupNames } from "@/game/RobloxUsers.ts";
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

const FLUSH_MS = 2_000; // Discord allows about 5 messages per 5 s per channel
const MAX_QUEUED = 200;
const MESSAGE_EMBED_CHARS = 6_000; // Discord's cap across all embeds of one message
const MESSAGE_CHARS = 2_000;
const CHAT_LINES = 40;
const CHAT = "game.chat";
const NAME_TTL_MS = 60 * 60_000;
const THUMBNAILS = "https://thumbnails.roblox.com/v1/assets";
const MAX_THUMBNAILS = 500;

let client: Client | undefined;
const names = new Map<number, { name: string; at: number }>();
const thumbnails = new Map<string, string | null>();
const subscribed = new Set<string>();
const halted = new Map<string, string>();
const queues = new Map<string, { envelopes: KafkaEnvelope[]; dropped: number }>();

const channelsFor = (topic: string) =>
	(db.query(`SELECT channelId FROM kafka_feeds WHERE topic = ?`).all(topic) as { channelId: string }[]).map(
		(r) => r.channelId,
	);

/** Why a topic's feed stopped, if it has; cleared only by a restart, which is how an updated schema arrives */
export const haltedReason = (topic: string): string | undefined => halted.get(topic);

async function halt(topic: string, reason: string): Promise<void> {
	halted.set(topic, reason);
	console.error(`[kafka feed] halted ${topic}: ${reason}`);
	const notice =
		`**\`${topic}\` feed halted** — a message no longer matches the bot's schema for it (\`${clip(reason, 300)}\`). ` +
		"Nothing more is posted until the bot is updated to the new format.";
	for (const channelId of channelsFor(topic)) {
		const channel = await client?.channels.fetch(channelId).catch(() => null);
		if (channel?.isSendable())
			await channel.send({ content: notice, allowedMentions: { parse: [] } }).catch(() => {});
	}
}

function enqueue(raw: KafkaEnvelope): void {
	if (halted.has(raw.topic)) return;
	const checked = checkPayload(raw.topic, raw.data);
	if (!checked.ok) {
		void halt(raw.topic, checked.reason);
		return;
	}
	const envelope = { ...raw, data: checked.data };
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
async function namesOf(ids: number[]): Promise<Map<number, string>> {
	const now = Date.now();
	const stale = [...new Set(ids)].filter((id) => (names.get(id)?.at ?? 0) < now - NAME_TTL_MS);
	for (const [id, name] of await lookupNames(stale)) names.set(id, { name, at: now });
	return new Map(
		ids.flatMap((id): [number, string][] => {
			const entry = names.get(id);
			return entry ? [[id, entry.name]] : [];
		}),
	);
}

// a moderated or non-image asset has no thumbnail; a failed lookup is not remembered
async function thumbnailsOf(ids: string[]): Promise<Map<string, string>> {
	const missing = [...new Set(ids)].filter((id) => !thumbnails.has(id));
	if (missing.length > 0) {
		const query = new URLSearchParams({ assetIds: missing.join(","), size: "420x420", format: "Png" });
		const res = await fetch(`${THUMBNAILS}?${query}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
		const body = res?.ok
			? ((await res.json()) as { data: { targetId: number; state: string; imageUrl?: string }[] })
			: undefined;
		for (const { targetId, state, imageUrl } of body?.data ?? []) {
			if (state === "Pending") continue;
			thumbnails.set(String(targetId), state === "Completed" && imageUrl ? imageUrl : null);
			if (thumbnails.size > MAX_THUMBNAILS) thumbnails.delete(thumbnails.keys().next().value as string);
		}
	}
	const found = new Map<string, string>();
	for (const id of ids) {
		const url = thumbnails.get(id);
		if (url) found.set(id, url);
	}
	return found;
}

const embedChars = (embed: EmbedBuilder) =>
	(embed.data.title?.length ?? 0) +
	(embed.data.description?.length ?? 0) +
	(embed.data.footer?.text.length ?? 0) +
	(embed.data.author?.name.length ?? 0);

async function flush(channelId: string, queue: { envelopes: KafkaEnvelope[]; dropped: number }): Promise<void> {
	const next = queue.envelopes.slice(0, CHAT_LINES);
	const lookups: FeedLookups = {
		names: await namesOf(next.flatMap(userIdsOf)),
		images: await thumbnailsOf(next.flatMap((e) => imageIdOf(e) ?? [])),
	};
	const lines = queue.dropped > 0 ? [`-# ${queue.dropped} earlier message(s) skipped, too many to post`] : [];
	queue.dropped = 0;

	// a run of chat is one message of lines; anything else, up to the next chat, a message of embeds
	const embeds: EmbedBuilder[] = [];
	if (queue.envelopes[0]?.topic === CHAT) {
		let chars = lines.join("\n").length;
		while (queue.envelopes[0]?.topic === CHAT && lines.length < CHAT_LINES) {
			const line = chatLine(queue.envelopes[0], lookups);
			if (chars + line.length + 1 > MESSAGE_CHARS) break;
			chars += line.length + 1;
			lines.push(line);
			queue.envelopes.shift();
		}
	} else {
		let chars = 0;
		while (embeds.length < 10 && queue.envelopes[0] && queue.envelopes[0].topic !== CHAT) {
			const embed = feedEmbed(queue.envelopes[0], lookups);
			if (embeds.length > 0 && chars + embedChars(embed) > MESSAGE_EMBED_CHARS) break;
			chars += embedChars(embed);
			embeds.push(embed);
			queue.envelopes.shift();
		}
	}

	const channel = await client?.channels.fetch(channelId).catch(() => null);
	if (!channel?.isSendable()) {
		console.error(`[kafka feed] ${channelId} is gone or not sendable; dropping what was due`);
		return;
	}
	await channel
		.send({ content: lines.join("\n") || undefined, embeds, allowedMentions: { parse: [] } })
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
