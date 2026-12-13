import { type Client, EmbedBuilder, Events, type Message, type PartialMessage } from "discord.js";
import { Config } from "@/Config.ts";
import { channels, forget, missing, remember, revise, type Snapshot, snap, window } from "@/discord/Archive.ts";
import { buttons, clip, LogColor, log, logChannel, when } from "@/discord/Log.ts";

// plain-text footer, so IDs stay selectable on desktop
const ids = (authorId: string | undefined, messageId: string) => ({
	text: `Author: ${authorId ?? "unknown"} | Message ID: ${messageId}`,
});

function text(snapshot: Snapshot | undefined): string | undefined {
	if (!snapshot) return undefined;
	const parts = [snapshot.content];
	if (snapshot.attachments.length) parts.push(`[attachments: ${snapshot.attachments.join(", ")}]`);
	return parts.filter(Boolean).join("\n") || undefined;
}

const NOT_CACHED = "*Content unknown — sent before the bot last started, or too far back to be archived.*";

const ignored = (message: Message | PartialMessage) =>
	!message.inGuild() ||
	message.channelId === logChannel() ||
	// pruned every deploy; a pre-restart post arrives uncached, with no author to recognize it by
	message.channelId === Config.discord.buildChannelId ||
	message.webhookId === Config.discord.githubWebhookId ||
	message.author?.bot === true; // edits mostly link embeds resolving, deletes the bot's own cleanup

type Deletion = { guildId: string; channelId: string; messageId: string; created: number };

async function logDeleted(snapshot: Snapshot | undefined, at: Deletion, title: string): Promise<void> {
	const content = text(snapshot);
	const from = snapshot ? `<@${snapshot.authorId}>` : "*unknown*";
	const embed = new EmbedBuilder()
		.setColor(LogColor.Remove)
		.setTitle(title)
		.setDescription(
			[
				`**From:** ${from}　**In:** <#${at.channelId}>`,
				"",
				content ? clip(content, 3500) : NOT_CACHED,
				"",
				`**Sent** ${when(at.created)}　**Deleted** ${when(Date.now())} (${when(Date.now(), "R")})`,
			].join("\n"),
		)
		.setFooter(ids(snapshot?.authorId, at.messageId));

	const before = window(at.channelId).findLast((s) => BigInt(s.id) < BigInt(at.messageId));
	const channelUrl = `https://discord.com/channels/${at.guildId}/${at.channelId}`;
	const jump = before ? `${channelUrl}/${before.id}` : channelUrl;
	await log(embed, buttons(snapshot?.authorId, jump, "Jump to Context"));
}

// logged by a sweep, so their later delete event is skipped
const swept = new Set<string>();
const unlogged = new Set<string>();

/** Deletes a message without logging it, for one holding something that must not be repeated, like a /verify code */
export async function deleteUnlogged(message: Message): Promise<void> {
	unlogged.add(message.id);
	await message.delete().catch(() => unlogged.delete(message.id));
}

async function onDelete(message: Message | PartialMessage): Promise<void> {
	if (ignored(message) || !message.guildId) return;
	const archived = forget(message.channelId, message.id);
	if (swept.delete(message.id) || unlogged.delete(message.id)) return;
	const snapshot = message.partial ? archived : snap(message);
	await logDeleted(
		snapshot,
		{
			guildId: message.guildId,
			channelId: message.channelId,
			messageId: message.id,
			created: message.createdTimestamp,
		},
		"Message Deleted",
	);
	queueSweep(message.channelId);
}

async function onEdit(before: Message | PartialMessage, after: Message | PartialMessage): Promise<void> {
	if (ignored(after)) return;
	if (after.partial) after = await after.fetch().catch(() => after);
	if (after.partial || after.author.bot) return;
	if (!before.partial && before.content === after.content) return; // an embed resolving, a pin, and the like

	const archived = window(after.channelId).find((s) => s.id === after.id);
	const previous = text(before.partial ? archived : snap(before));
	revise(snap(after));

	const embed = new EmbedBuilder()
		.setColor(LogColor.Change)
		.setTitle("Message Edited")
		.setDescription(
			[
				`**From:** <@${after.author.id}>　**In:** <#${after.channelId}>`,
				"",
				"**Before**",
				previous ? clip(previous, 1700) : NOT_CACHED,
				"",
				"**After**",
				clip(text(snap(after)) ?? "*no text*", 1700),
				"",
				`**Sent** ${when(after.createdTimestamp)}　**Edited** ${when(after.editedTimestamp ?? Date.now())}`,
			].join("\n"),
		)
		.setFooter(ids(after.author.id, after.id));
	await log(embed, buttons(after.author.id, after.url, "Jump to Message"));
}

// a cleanup deletes in bursts; one check per channel per burst is enough
const SWEEP_DELAY_MS = 2000;

const pending = new Map<string, ReturnType<typeof setTimeout>>();

function queueSweep(channel: string): void {
	clearTimeout(pending.get(channel));
	pending.set(
		channel,
		setTimeout(() => {
			pending.delete(channel);
			void sweep(channel);
		}, SWEEP_DELAY_MS),
	);
}

// logs archived messages that vanished without a delete event reaching the bot
async function sweep(channel: string): Promise<void> {
	const oldest = window(channel)[0];
	if (!oldest) return;
	try {
		const target = await client.channels.fetch(channel);
		if (!target?.isTextBased() || target.isDMBased()) return;
		const limit = 100;
		// `after` is exclusive, so start one snowflake earlier to include the oldest itself
		const fetched = await target.messages.fetch({
			after: (BigInt(oldest.id) - 1n).toString(),
			limit,
			cache: false,
		});
		const present = new Set(fetched.keys());
		// a full page may have stopped short of the newest archived message, which is then unchecked, not missing
		const newest =
			fetched.size < limit ? undefined : [...present].reduce((a, b) => (BigInt(a) > BigInt(b) ? a : b));
		for (const snapshot of missing(channel, present, newest)) {
			forget(channel, snapshot.id);
			swept.add(snapshot.id);
			setTimeout(() => swept.delete(snapshot.id), 60_000);
			await logDeleted(
				snapshot,
				{
					guildId: target.guildId,
					channelId: channel,
					messageId: snapshot.id,
					created: snapshot.createdTimestamp,
				},
				"Message Deleted (found missing)",
			);
		}
	} catch (err) {
		console.error(`[log] sweeping ${channel} failed:`, err);
	}
}

/** Sweeps every archived channel, e.g. after a ban purged someone's messages. */
export async function sweepAll(): Promise<void> {
	for (const channel of [...channels()]) await sweep(channel);
}

function onCreate(message: Message): void {
	if (ignored(message)) return;
	remember(snap(message));
}

let client: Client;

export function startMessageLog(c: Client): void {
	client = c;
	client.on(Events.MessageCreate, onCreate);
	client.on(Events.MessageDelete, (message) => void onDelete(message));
	client.on(Events.MessageBulkDelete, (messages) => {
		for (const message of messages.values()) void onDelete(message);
	});
	client.on(Events.MessageUpdate, (before, after) => void onEdit(before, after));
}
