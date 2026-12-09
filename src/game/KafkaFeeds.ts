import type { Client, EmbedBuilder } from "discord.js";
import { Config } from "@/Config.ts";
import { clip } from "@/discord/Log.ts";
import {
	ANNOUNCEMENT,
	chatLine,
	type FeedLookups,
	feedEmbed,
	GALLERY_TAGS,
	galleryPost,
	imageIdOf,
	userIdsOf,
} from "@/game/FeedFormats.ts";
import { closePost, forumsWithPost, isForum, isGallery, openGalleryPost, sendToPost } from "@/game/FeedForums.ts";
import { checkPayload } from "@/game/FeedSchemas.ts";
import { type KafkaEnvelope, kafkaRead, kafkaSubscribe } from "@/game/Kafka.ts";
import { lookupNames } from "@/game/RobloxUsers.ts";
import { db } from "@/util/Database.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS kafka_feeds (
		channelId TEXT NOT NULL,
		topic TEXT NOT NULL,
		PRIMARY KEY (channelId, topic)
	);
	CREATE TABLE IF NOT EXISTS kafka_gallery_posts (
		channelId TEXT NOT NULL,
		eventId TEXT NOT NULL,
		topic TEXT NOT NULL,
		at INTEGER NOT NULL,
		PRIMARY KEY (channelId, eventId)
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
const MAX_GALLERY_QUEUED = 5_000; // a backfill queues all of a topic that Kafka still holds
const MESSAGE_EMBED_CHARS = 6_000; // Discord's cap across all embeds of one message
const MESSAGE_CHARS = 2_000;
const CHAT_LINES = 40;
const CHAT = "game.chat";
const isLine = (envelope: KafkaEnvelope | undefined): envelope is KafkaEnvelope =>
	envelope?.topic === CHAT || envelope?.topic === ANNOUNCEMENT;
const NAME_TTL_MS = 60 * 60_000;
const THUMBNAILS = "https://thumbnails.roblox.com/v1/assets";
const MAX_THUMBNAILS = 500;

const LIFECYCLE = "game.server_lifecycle";

// jobId is set only for a forum feed, "" for messages no server sent; closing once that server has shut down
// perMessage: each message opens a post of its own, which no server shutdown closes
type Queue = {
	channelId: string;
	jobId?: string;
	perMessage: boolean;
	envelopes: KafkaEnvelope[];
	dropped: number;
	closing: boolean;
};

/** A gallery forum takes every topic a post per message; any forum takes bug reports and surveys that way */
export const postPerMessage = (channelId: string, topic: string) =>
	isGallery(channelId) || (isForum(channelId) && Object.hasOwn(GALLERY_TAGS, topic));

let client: Client | undefined;
const names = new Map<number, { name: string; at: number }>();
const thumbnails = new Map<string, string | null>();
const subscribed = new Set<string>();
const halted = new Map<string, string>();
const queues = new Map<string, Queue>();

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
	for (const channelId of channelsFor(envelope.topic)) queueFor(channelId, envelope);

	const { state } = envelope.data as { state?: string };
	if (envelope.topic === LIFECYCLE && state === "shutdown" && envelope.server) serverGone(envelope.server.jobId);
}

const postsKey = (channelId: string) => `${channelId}#posts`;

function queueFor(channelId: string, envelope: KafkaEnvelope): void {
	const perMessage = postPerMessage(channelId, envelope.topic);
	const jobId = !perMessage && isForum(channelId) ? (envelope.server?.jobId ?? "") : undefined;
	const key = perMessage ? postsKey(channelId) : jobId === undefined ? channelId : `${channelId}:${jobId}`;
	const queue = queues.get(key) ?? { channelId, jobId, perMessage, envelopes: [], dropped: 0, closing: false };
	queues.set(key, queue);
	queue.envelopes.push(envelope);
	if (queue.envelopes.length > (perMessage ? MAX_GALLERY_QUEUED : MAX_QUEUED)) {
		queue.envelopes.shift();
		queue.dropped++;
	}
}

/**
 * Puts an /announce a server showed into the chat feeds, among that server's chat. A text channel, which mixes every
 * server, takes it only once: pass `everyServer` for the first server's call alone
 */
export function feedAnnouncement(text: string, jobId: string, everyServer: boolean): void {
	const envelope: KafkaEnvelope = {
		eventId: `announcement-${jobId}`,
		topic: ANNOUNCEMENT,
		at: Date.now(),
		server: { jobId, placeVersion: 0 },
		data: { text },
	};
	for (const channelId of channelsFor(CHAT)) if (everyServer || isForum(channelId)) queueFor(channelId, envelope);
}

// a post with messages still queued closes once they are posted
function serverGone(jobId: string): void {
	for (const queue of queues.values()) if (queue.jobId === jobId) queue.closing = true;
	for (const forumId of forumsWithPost(jobId)) {
		if (queues.has(`${forumId}:${jobId}`) || !client) continue;
		void closePost(client, forumId, jobId).catch((err) =>
			console.error("[kafka feed] closing a post failed:", err),
		);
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
	if (isForum(channelId)) follow(LIFECYCLE);
	return added.changes > 0;
}

/** False if the channel didn't have it */
export function unsubscribeFeed(channelId: string, topic: string): boolean {
	return db.query(`DELETE FROM kafka_feeds WHERE channelId = ? AND topic = ?`).run(channelId, topic).changes > 0;
}

const postedTo = (channelId: string, eventId: string) =>
	db.query(`SELECT 1 FROM kafka_gallery_posts WHERE channelId = ? AND eventId = ?`).get(channelId, eventId) !== null;

const recordPost = db.query(
	`INSERT OR IGNORE INTO kafka_gallery_posts (channelId, eventId, topic, at) VALUES (?, ?, ?, ?)`,
);

/**
 * Queues the topic's messages Kafka still holds, from `since` (by default as far back as it keeps), that the gallery
 * hasn't posted, oldest first; how many. A message that no longer fits the schema is skipped, not halted on
 */
export async function backfillGallery(
	channelId: string,
	topic: string,
	since = Date.now() - Config.kafka.retentionMs,
): Promise<number> {
	if (halted.has(topic)) return 0;
	const found = new Map<string, KafkaEnvelope>();
	for (;;) {
		const page = await kafkaRead(topic, since);
		for (const raw of page) {
			const checked = checkPayload(topic, raw.data);
			if (checked.ok && !postedTo(channelId, raw.eventId)) found.set(raw.eventId, { ...raw, data: checked.data });
		}
		const last = page.at(-1)?.at;
		// a page is in arrival order, so the next starts a margin before its last `at` to catch late batches
		const next = last === undefined ? since : last - Config.kafka.catchUpMarginMs;
		if (page.length < Config.kafka.readPage || next <= since) break;
		since = next;
	}
	const queued = new Set(queues.get(postsKey(channelId))?.envelopes.map((e) => e.eventId));
	const missing = [...found.values()].filter((e) => !queued.has(e.eventId)).sort((a, b) => a.at - b.at);
	for (const envelope of missing) queueFor(channelId, envelope);
	return missing.length;
}

// from a margin before the newest post, so a restart doesn't lose what arrived while the bot was down
function catchUpGallery(channelId: string, topic: string): void {
	const newest = (
		db
			.query(`SELECT MAX(at) AS at FROM kafka_gallery_posts WHERE channelId = ? AND topic = ?`)
			.get(channelId, topic) as { at: number | null }
	).at;
	const since = newest === null ? undefined : newest - Config.kafka.catchUpMarginMs;
	backfillGallery(channelId, topic, since).catch((err) =>
		console.error(`[kafka feed] catching up ${topic} in ${channelId} failed:`, err),
	);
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

async function flush(queue: Queue): Promise<void> {
	const { channelId, jobId } = queue;
	const next = queue.envelopes.slice(0, CHAT_LINES);
	const lookups: FeedLookups = {
		names: await namesOf(next.flatMap(userIdsOf)),
		images: await thumbnailsOf(next.flatMap((e) => imageIdOf(e) ?? [])),
	};
	const lines = queue.dropped > 0 ? [`-# ${queue.dropped} earlier message(s) skipped, too many to post`] : [];
	queue.dropped = 0;

	if (queue.perMessage) {
		while (queue.envelopes[0] && postedTo(channelId, queue.envelopes[0].eventId)) queue.envelopes.shift();
		const envelope = queue.envelopes.shift();
		if (!envelope || !client) return;
		const payload = {
			content: lines.join("\n") || undefined,
			embeds: [feedEmbed(envelope, lookups)],
			allowedMentions: { parse: [] },
		};
		try {
			await openGalleryPost(client, channelId, galleryPost(envelope), payload);
			recordPost.run(channelId, envelope.eventId, envelope.topic, envelope.at);
		} catch (err) {
			console.error(`[kafka feed] opening a post in ${channelId} failed:`, err);
		}
		return;
	}

	// a run of chat is one message of lines; anything else, up to the next chat, a message of embeds
	const embeds: EmbedBuilder[] = [];
	if (isLine(queue.envelopes[0])) {
		let chars = lines.join("\n").length;
		while (isLine(queue.envelopes[0]) && lines.length < CHAT_LINES) {
			const line = chatLine(queue.envelopes[0], lookups);
			if (chars + line.length + 1 > MESSAGE_CHARS) break;
			chars += line.length + 1;
			lines.push(line);
			queue.envelopes.shift();
		}
	} else {
		let chars = 0;
		while (embeds.length < 10 && queue.envelopes[0] && !isLine(queue.envelopes[0])) {
			const embed = feedEmbed(queue.envelopes[0], lookups);
			if (embeds.length > 0 && chars + embedChars(embed) > MESSAGE_EMBED_CHARS) break;
			chars += embedChars(embed);
			embeds.push(embed);
			queue.envelopes.shift();
		}
	}

	if (!client) return;
	const payload = { content: lines.join("\n") || undefined, embeds, allowedMentions: { parse: [] } };
	if (jobId !== undefined) {
		await sendToPost(client, channelId, jobId, payload).catch((err) =>
			console.error(`[kafka feed] posting to ${channelId} for ${jobId || "no server"} failed:`, err),
		);
		return;
	}
	const channel = await client.channels.fetch(channelId).catch(() => null);
	if (!channel?.isSendable()) {
		console.error(`[kafka feed] ${channelId} is gone or not sendable; dropping what was due`);
		return;
	}
	await channel.send(payload).catch((err) => console.error(`[kafka feed] posting to ${channelId} failed:`, err));
}

async function drain(key: string, queue: Queue): Promise<void> {
	if (queue.envelopes.length > 0) await flush(queue);
	if (queue.envelopes.length > 0) return;
	queues.delete(key);
	if (queue.closing && queue.jobId && client) await closePost(client, queue.channelId, queue.jobId);
}

export function startKafkaFeeds(c: Client): void {
	client = c;
	const rows = db.query(`SELECT DISTINCT channelId, topic FROM kafka_feeds`).all() as {
		channelId: string;
		topic: string;
	}[];
	for (const { channelId, topic } of rows) {
		follow(topic);
		if (isForum(channelId)) follow(LIFECYCLE);
		if (postPerMessage(channelId, topic)) catchUpGallery(channelId, topic);
	}

	let flushing = false;
	setInterval(async () => {
		if (flushing) return;
		flushing = true;
		try {
			await Promise.all(
				[...queues].map(([key, queue]) =>
					drain(key, queue).catch((err) => console.error("[kafka feed] flush failed:", err)),
				),
			);
		} finally {
			flushing = false;
		}
	}, FLUSH_MS);
}
