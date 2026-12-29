import {
	AttachmentBuilder,
	ButtonBuilder,
	type ButtonInteraction,
	ButtonStyle,
	type Client,
	EmbedBuilder,
	Events,
	type Message,
	MessageFlags,
	type PartialMessage,
} from "discord.js";
import { Config } from "@/Config.ts";
import { channels, forget, missing, remember, revise, type Snapshot, snap, window } from "@/discord/Archive.ts";
import { renderDiff } from "@/discord/EditDiff.ts";
import { buttons, clip, LogColor, log, logChannel, when } from "@/discord/Log.ts";
import { db } from "@/util/Database.ts";

// each logged edit's full text, for its View Full Edit button
db.run(`
	CREATE TABLE IF NOT EXISTS logged_edits (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		messageUrl TEXT NOT NULL,
		before TEXT,
		after TEXT NOT NULL,
		at INTEGER NOT NULL
	);
`);

const EDIT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const FULL_EDIT_BUTTON = "log:full-edit:";

function storeEdit(messageUrl: string, before: string | undefined, after: string): number {
	const now = Date.now();
	db.query(`DELETE FROM logged_edits WHERE at < ?`).run(now - EDIT_KEEP_MS);
	const { lastInsertRowid } = db
		.query(`INSERT INTO logged_edits (messageUrl, before, after, at) VALUES (?, ?, ?, ?)`)
		.run(messageUrl, before ?? null, after, now);
	return Number(lastInsertRowid);
}

const FULL_SIDE = 2900; // two embeds share a message's 6,000-character total; longer text comes as files too

async function showFullEdit(interaction: ButtonInteraction): Promise<void> {
	const id = Number(interaction.customId.slice(FULL_EDIT_BUTTON.length));
	const row = db.query(`SELECT * FROM logged_edits WHERE id = ?`).get(id) as {
		messageUrl: string;
		before: string | null;
		after: string;
	} | null;
	if (!row) {
		await interaction.reply({
			content: "That edit is no longer stored (kept 30 days).",
			flags: MessageFlags.Ephemeral,
		});
		return;
	}
	const before = row.before ?? NOT_CACHED;
	const long = before.length > FULL_SIDE || row.after.length > FULL_SIDE;
	await interaction.reply({
		embeds: [
			new EmbedBuilder().setColor(LogColor.Remove).setTitle("Before").setDescription(clip(before, FULL_SIDE)),
			new EmbedBuilder()
				.setColor(LogColor.Lift)
				.setTitle("After")
				.setDescription(clip(row.after, FULL_SIDE))
				.setURL(row.messageUrl),
		],
		files: long
			? [
					new AttachmentBuilder(Buffer.from(before), { name: "before.txt" }),
					new AttachmentBuilder(Buffer.from(row.after), { name: "after.txt" }),
				]
			: [],
		flags: MessageFlags.Ephemeral,
		allowedMentions: { parse: [] },
	});
}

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

	const current = text(snap(after)) ?? "";
	const diff = previous ? renderDiff(previous, current, 3500) : undefined;
	const change =
		diff ??
		[
			"**Before**",
			previous ? clip(previous, 1700) : NOT_CACHED,
			"",
			"**After**",
			clip(current || "*no text*", 1700),
		].join("\n");
	const embed = new EmbedBuilder()
		.setColor(LogColor.Change)
		.setTitle("Message Edited")
		.setDescription(
			[
				`**From:** <@${after.author.id}>　**In:** <#${after.channelId}>`,
				"",
				change,
				"",
				`**Sent** ${when(after.createdTimestamp)}　**Edited** ${when(after.editedTimestamp ?? Date.now())}`,
			].join("\n"),
		)
		.setFooter(ids(after.author.id, after.id));
	const components = buttons(after.author.id, after.url, "Jump to Message");
	const editId = storeEdit(after.url, previous, current);
	components[0]?.addComponents(
		new ButtonBuilder()
			.setCustomId(`${FULL_EDIT_BUTTON}${editId}`)
			.setLabel("View Full Edit")
			.setStyle(ButtonStyle.Secondary),
	);
	await log(embed, components);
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
	client.on(Events.InteractionCreate, (interaction) => {
		if (!interaction.isButton() || !interaction.customId.startsWith(FULL_EDIT_BUTTON)) return;
		void showFullEdit(interaction).catch((err: unknown) => console.error("[log] showing a full edit failed:", err));
	});
}
