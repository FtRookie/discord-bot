import {
	ChannelType,
	type Client,
	type ForumChannel,
	ForumLayoutType,
	type MessageCreateOptions,
	SortOrderType,
	type TextChannel,
	ThreadAutoArchiveDuration,
} from "discord.js";
import { serverKind } from "@/game/Acks.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { db } from "@/util/Database.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS kafka_forums (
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

export const isForum = (channelId: string) => forums.has(channelId);

/** Lists the forum's posts by latest activity, and routes its feed per server from now on */
export async function adoptForum(forum: ForumChannel): Promise<void> {
	await forum.edit({ defaultForumLayout: ForumLayoutType.ListView, defaultSortOrder: SortOrderType.LatestActivity });
	markForum(forum.id);
}

function markForum(channelId: string): void {
	db.query(`INSERT OR IGNORE INTO kafka_forums (channelId) VALUES (?)`).run(channelId);
	forums.add(channelId);
}

/** A list-layout forum copying the text channel's name, place and permissions; the text channel is left as it is */
export async function forumFrom(channel: TextChannel): Promise<ForumChannel> {
	const forum = await channel.guild.channels.create({
		name: channel.name,
		type: ChannelType.GuildForum,
		parent: channel.parentId,
		position: channel.position,
		permissionOverwrites: [...channel.permissionOverwrites.cache.values()],
		topic: channel.topic ?? undefined,
		nsfw: channel.nsfw,
		defaultForumLayout: ForumLayoutType.ListView,
		defaultSortOrder: SortOrderType.LatestActivity,
		reason: "Kafka feed forum, one post per game server",
	});
	markForum(forum.id);
	return forum;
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
