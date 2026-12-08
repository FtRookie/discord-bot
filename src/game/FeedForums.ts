import {
	ChannelType,
	type Client,
	type ForumChannel,
	ForumLayoutType,
	type MessageCreateOptions,
	SortOrderType,
	ThreadAutoArchiveDuration,
} from "discord.js";
import { serverKind } from "@/game/Acks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { db } from "@/util/Database.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS kafka_forums (
		channelId TEXT PRIMARY KEY
	);
	CREATE TABLE IF NOT EXISTS kafka_galleries (
		channelId TEXT PRIMARY KEY
	);
	CREATE TABLE IF NOT EXISTS kafka_posts (
		forumId TEXT NOT NULL,
		jobId TEXT NOT NULL,
		threadId TEXT NOT NULL,
		closed INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (forumId, jobId)
	);
`);

const NO_SERVER = "No server"; // the post for messages no server sent, such as publishes and survey answers

type Post = { threadId: string; closed: number };

const forums = new Set(
	(db.query(`SELECT channelId FROM kafka_forums`).all() as { channelId: string }[]).map((r) => r.channelId),
);

const galleries = new Set(
	(db.query(`SELECT channelId FROM kafka_galleries`).all() as { channelId: string }[]).map((r) => r.channelId),
);

export const isForum = (channelId: string) => forums.has(channelId);

export const isGallery = (channelId: string) => galleries.has(channelId);

/**
 * A gallery-layout forum gets a post per message from now on; any other forum is set to list its posts by latest
 * activity, and gets a post per server. A forum whose layout changed takes its new shape when subscribed again
 */
export async function adoptForum(forum: ForumChannel): Promise<void> {
	const gallery = forum.defaultForumLayout === ForumLayoutType.GalleryView;
	if (!gallery)
		await forum.edit({
			defaultForumLayout: ForumLayoutType.ListView,
			defaultSortOrder: SortOrderType.LatestActivity,
		});
	const [into, from, table, other] = gallery
		? [galleries, forums, "kafka_galleries", "kafka_forums"]
		: [forums, galleries, "kafka_forums", "kafka_galleries"];
	db.query(`DELETE FROM ${other} WHERE channelId = ?`).run(forum.id);
	db.query(`INSERT OR IGNORE INTO ${table} (channelId) VALUES (?)`).run(forum.id);
	from.delete(forum.id);
	into.add(forum.id);
}

const MAX_TAGS = 20; // Discord's cap on a forum's tags; a post takes at most 5

/** Adds the tags the forum doesn't have yet, as many as fit under Discord's cap, in the order given */
export async function addTags(forum: ForumChannel, names: string[]): Promise<ForumChannel> {
	const missing = names.filter((name) => !forum.availableTags.some((tag) => tag.name === name));
	const room = missing.slice(0, MAX_TAGS - forum.availableTags.length);
	if (room.length === 0) return forum;
	return forum.setAvailableTags([...forum.availableTags, ...room.map((name) => ({ name }))]);
}

/** Opens a post of its own for one message, tagged, adding to the forum any tag it doesn't have yet */
export async function openGalleryPost(
	client: Client,
	forumId: string,
	post: { title: string; tags: string[] },
	payload: MessageCreateOptions,
): Promise<void> {
	const forum = await client.channels.fetch(forumId);
	if (forum?.type !== ChannelType.GuildForum) throw new Error("not a forum channel");
	const tagged = await addTags(forum, post.tags);
	const appliedTags = post.tags.flatMap((name) => tagged.availableTags.find((tag) => tag.name === name)?.id ?? []);
	await tagged.threads.create({
		name: post.title,
		autoArchiveDuration: ThreadAutoArchiveDuration.OneWeek,
		appliedTags: appliedTags.slice(0, 5),
		message: payload,
	});
}

const postOf = (forumId: string, jobId: string) =>
	db
		.query(`SELECT threadId, closed FROM kafka_posts WHERE forumId = ? AND jobId = ?`)
		.get(forumId, jobId) as Post | null;

const postTitle = (jobId: string, kind: string | undefined) =>
	!jobId ? NO_SERVER : kind ? `${jobId} [${kind}]` : jobId;

let probing: Promise<unknown> | undefined;

// a server says its kind only in answer to a command, so an unknown one is pinged; posts opening together share one
async function kindOf(jobId: string) {
	if (!serverKind(jobId)) {
		probing ??= publishAndCollect(createCommand("ping"))
			.catch(() => [])
			.finally(() => {
				probing = undefined;
			});
		await probing;
	}
	return serverKind(jobId);
}

/** Sends into the server's post, opening one titled with its jobId and kind on its first message */
export async function sendToPost(client: Client, forumId: string, jobId: string, payload: MessageCreateOptions) {
	const post = postOf(forumId, jobId);
	if (post) {
		const thread = await client.channels.fetch(post.threadId).catch(() => null);
		if (thread?.isThread() && !thread.locked) {
			await thread.send(payload);
			const kind = serverKind(jobId);
			if (kind && thread.name !== postTitle(jobId, kind))
				await thread.setName(postTitle(jobId, kind)).catch(() => {});
			return;
		}
	}

	const forum = await client.channels.fetch(forumId);
	if (forum?.type !== ChannelType.GuildForum) throw new Error("not a forum channel");
	const thread = await forum.threads.create({
		name: postTitle(jobId, jobId ? await kindOf(jobId) : undefined),
		autoArchiveDuration: ThreadAutoArchiveDuration.OneHour,
		message: payload,
	});
	db.query(
		`INSERT INTO kafka_posts (forumId, jobId, threadId, closed) VALUES (?, ?, ?, 0)
		ON CONFLICT(forumId, jobId) DO UPDATE SET threadId = excluded.threadId, closed = 0`,
	).run(forumId, jobId, thread.id);
}

/** The feed post a thread is, if it is one */
export const postByThread = (threadId: string) =>
	(db.query(`SELECT forumId, jobId, closed FROM kafka_posts WHERE threadId = ?`).get(threadId) as {
		forumId: string;
		jobId: string;
		closed: number;
	} | null) ?? undefined;

/** The forums holding an open post for the server */
export const forumsWithPost = (jobId: string) =>
	(
		db.query(`SELECT forumId FROM kafka_posts WHERE jobId = ? AND closed = 0`).all(jobId) as { forumId: string }[]
	).map((r) => r.forumId);

/** Says the server is gone, then closes and locks its post so nothing more lands there */
export async function closePost(client: Client, forumId: string, jobId: string): Promise<void> {
	const post = postOf(forumId, jobId);
	if (!post || post.closed) return;
	db.query(`UPDATE kafka_posts SET closed = 1 WHERE forumId = ? AND jobId = ?`).run(forumId, jobId);
	const thread = await client.channels.fetch(post.threadId).catch(() => null);
	if (!thread?.isThread()) return;
	await thread.send({ content: "**Server shut down.**", allowedMentions: { parse: [] } }).catch(() => {});
	await thread.edit({ archived: true, locked: true, reason: "Game server shut down" }).catch(() => {});
}
