import { EmbedBuilder, escapeMarkdown } from "discord.js";
import { clip, LogColor, when } from "@/discord/Log.ts";
import type { KafkaEnvelope } from "@/game/Kafka.ts";

/** Names and thumbnails looked up for a batch, by Roblox user id and asset id */
export type FeedLookups = { names: Map<number, string>; images: Map<string, string> };

type Line = string | false | undefined;
type Layout = { title: string; color?: number; lines: Line[]; body?: string; image?: string };
type Data = Record<string, unknown>;

const USER_KEYS = ["userId", "reporterId", "targetId", "by", "creatorId"];
const ASSET_URL = "https://create.roblox.com/store/asset/";
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const MODEL_ERROR = "Model error";

/** Every Roblox user id a payload names, for one batched name lookup */
export function userIdsOf(envelope: KafkaEnvelope): number[] {
	const data = (envelope.data ?? {}) as Data;
	const ids = USER_KEYS.map((key) => data[key]).filter((v): v is number => typeof v === "number");
	const ride = data.inRideMode as { userId: number }[] | undefined;
	return [...ids, ...(ride ?? []).map((r) => r.userId)];
}

/** The asset id of an image block content message, for a thumbnail */
export function imageIdOf(envelope: KafkaEnvelope): string | undefined {
	if (envelope.topic !== "game.block_content.image") return undefined;
	return assetId((envelope.data as Data).assetId);
}

const assetId = (value: unknown) => (typeof value === "string" ? value.match(/\d{3,20}/)?.[0] : undefined);

const escapeBlock = (text: string) => text.replace(/`(?=`)/g, `\`${ZERO_WIDTH_SPACE}`);
const block = (text: string, max: number, lang = "") => `\`\`\`${lang}\n${clip(escapeBlock(text), max)}\n\`\`\``;
const quote = (text: string, max = 1500) =>
	clip(text, max)
		.split("\n")
		.map((line) => `> ${line}`)
		.join("\n");
const row = (label: string, value: unknown) =>
	value === undefined || value === null || value === "" ? undefined : `**${label}** ${value}`;
const yesNo = (value: unknown) => (value === undefined ? undefined : value ? "yes" : "no");
const minutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`);
const bytes = (n: number) =>
	n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
const counts = (record: unknown) =>
	record && typeof record === "object"
		? Object.entries(record as Record<string, number>)
				.sort(([, a], [, b]) => b - a)
				.map(([k, v]) => `${k} ${v}`)
				.join(", ")
		: undefined;
const asset = (value: unknown) => {
	const id = assetId(value);
	return id ? `[${id}](${ASSET_URL}${id})` : typeof value === "string" ? `\`${clip(value, 200)}\`` : undefined;
};
const source = (data: Data, lookups: FeedLookups) =>
	[data.source, data.by !== undefined ? `by ${player(data.by, lookups)}` : undefined].filter(Boolean).join(" ");

function player(id: unknown, { names }: FeedLookups): string | undefined {
	if (typeof id !== "number") return undefined;
	return `[${names.get(id) ?? id}](https://www.roblox.com/users/${id}/profile) \`${id}\``;
}

/** Not a Kafka topic: the bot's own record of an /announce a server showed, laid out among its chat */
export const ANNOUNCEMENT = "bot.announcement";

/** A chat message as one line of text: `[channel] **name**: message`, the channel left out for RBXGeneral */
export function chatLine(envelope: KafkaEnvelope, { names }: FeedLookups): string {
	if (envelope.topic === ANNOUNCEMENT) {
		const { text } = envelope.data as { text: string };
		return clip(`📢 **Announcement**: ${escapeMarkdown(text.replace(/\s+/g, " "))}`, 1000);
	}
	const d = envelope.data as { userId: number; channel: string; text?: string };
	const channel = d.channel === "RBXGeneral" ? "" : `[${escapeMarkdown(d.channel)}] `;
	const name = escapeMarkdown(names.get(d.userId) ?? String(d.userId));
	const text = d.text === undefined ? "*text hidden by Roblox*" : escapeMarkdown(d.text.replace(/\s+/g, " "));
	return clip(`${channel}**${name}**: ${text}`, 1000);
}

const LAYOUTS: Record<string, (data: Data, lookups: FeedLookups) => Layout> = {
	"game.player_report": (d, l) => ({
		title: "Player report",
		color: LogColor.Warning,
		lines: [
			row("By", player(d.reporterId, l)),
			row("Against", `${player(d.targetId, l)} (as ${d.targetName})`),
			row("Reason", d.reason),
		],
		body: quote(String(d.body ?? "")),
	}),
	"game.player_ban": (d, l) => ({
		title: "Banned",
		color: LogColor.Ban,
		lines: [
			row("Player", player(d.userId, l)),
			row("Source", source(d, l)),
			row("Until", typeof d.until === "number" ? `${when(d.until)} (${when(d.until, "R")})` : "permanent"),
			row("Shown reason", d.displayReason),
			row("Private reason", d.privateReason),
		],
	}),
	"game.player_unban": (d, l) => ({
		title: "Unbanned",
		color: LogColor.Lift,
		lines: [row("Player", player(d.userId, l)), row("Source", source(d, l))],
	}),
	"game.player_kick": (d, l) => ({
		title: "Kicked",
		color: LogColor.Remove,
		lines: [
			row("Player", player(d.userId, l)),
			row("Source", source(d, l)),
			row("Shown reason", d.displayReason),
			row("Private reason", d.privateReason),
		],
	}),
	"game.anticheat": (d, l) => ({
		title: `Anticheat: ${d.kind}`,
		color: LogColor.Alert,
		lines: [
			row("Player", player(d.userId, l)),
			typeof d.count === "number" && d.count > 1 && row("Times", d.count),
		],
		body: typeof d.details === "string" ? block(d.details, 1500) : undefined,
	}),
	"game.malformed_remote": (d, l) => ({
		title: "Kicked for a malformed remote",
		color: LogColor.Alert,
		lines: [row("Player", player(d.userId, l)), row("Remote", `\`${d.remote}\``)],
		body: typeof d.details === "string" ? block(d.details, 1500) : undefined,
	}),
	"game.block_content.image": (d, l) => ({
		title: "Image on a block",
		lines: [row("Player", player(d.userId, l)), row("Block", d.block), row("Image", asset(d.assetId))],
		image: l.images.get(assetId(d.assetId) ?? ""),
	}),
	"game.block_content.sound": (d, l) => ({
		title: "Sound on a speaker",
		lines: [
			row("Player", player(d.userId, l)),
			row("Block", d.block),
			row("Sound", asset(d.soundId)),
			row("Volume", d.volume),
		],
	}),
	"game.block_content.speech": (d, l) => ({
		title: "Text to speech",
		lines: [row("Player", player(d.userId, l)), row("Block", d.block)],
		body: quote(String(d.text ?? "")),
	}),
	"game.block_content.loud": (d, l) => ({
		title: "Loud sound",
		color: LogColor.Warning,
		lines: [
			row("Player", player(d.userId, l)),
			row("Sound", asset(d.soundId)),
			row("Volume", d.volume),
			row("Loudness", `peak ${d.peak}, mean ${d.mean}`),
		],
	}),
	"game.bug_report": (d, l) => ({
		title: `Bug report: ${d.topic}`,
		color: LogColor.Warning,
		lines: [
			row("Player", player(d.userId, l)),
			row("Device", d.device),
			row("Severity", d.severity),
			d.modelError === true && `**${MODEL_ERROR}**`,
		],
		body: [quote(String(d.body ?? ""), 2000), typeof d.details === "string" && block(d.details, 1200)]
			.filter(Boolean)
			.join("\n"),
	}),
	"game.error": (d) => ({
		title: `Error (${d.source})${typeof d.count === "number" && d.count > 1 ? ` ×${d.count}` : ""}`,
		color: LogColor.Failed,
		lines: [],
		body: [block(String(d.message), 1500), typeof d.stack === "string" && block(d.stack, 1500)]
			.filter(Boolean)
			.join("\n"),
	}),
	"game.server_lifecycle": (d) => ({
		title: d.state === "start" ? "Server started" : "Server shut down",
		color: LogColor.System,
		lines: [],
	}),
	"game.server_stats": (d, l) => {
		const fps = [
			typeof d.physicsFpsMean === "number" && `mean ${d.physicsFpsMean.toFixed(0)}`,
			typeof d.physicsFpsMin === "number" && `min ${d.physicsFpsMin.toFixed(0)}`,
			typeof d.fpsLow1Percent === "number" && `1% low ${d.fpsLow1Percent.toFixed(0)}`,
		].filter(Boolean);
		const clients = Object.entries((d.clients ?? {}) as Record<string, { players: number; fpsMedian: number }>)
			.map(([device, c]) => `${device} ${c.players} at ${c.fpsMedian.toFixed(0)} fps`)
			.join(", ");
		const ride = ((d.inRideMode ?? []) as { userId: number; blocks: number }[])
			.map((r) => `${player(r.userId, l)} (${r.blocks} blocks)`)
			.join(", ");
		return {
			title: `Server stats${d.highLoad ? " · high load" : ""}`,
			color: d.highLoad || d.databaseUp === false ? LogColor.Warning : LogColor.Info,
			lines: [
				row("Players", `${d.players} / ${d.maxPlayers}`),
				row("Physics fps", fps.join(", ")),
				row(
					"Memory",
					typeof d.memoryMb === "number"
						? `${d.memoryMb.toFixed(0)} MB` +
								(typeof d.luauHeapMb === "number" ? `, Luau heap ${d.luauHeapMb} MB` : "")
						: undefined,
				),
				row(
					"Ping",
					typeof d.pingMsMedian === "number"
						? `median ${d.pingMsMedian.toFixed(0)} ms, max ${d.pingMsMax} ms`
						: undefined,
				),
				row("Clients", clients),
				row("Riding", ride),
				row("Database", d.databaseUp === undefined ? undefined : d.databaseUp ? "up" : "**down**"),
				row("Region", d.region),
				row("Uptime", typeof d.uptimeMinutes === "number" ? minutes(d.uptimeMinutes) : undefined),
			],
		};
	},
	"game.command_execution": (d) => ({
		title: `Command ${d.outcome}`,
		lines: [row("Command", `\`${d.commandId}\``), row("Server kind", d.kind)],
		body: typeof d.response === "string" && d.response ? quote(d.response, 1000) : undefined,
	}),
	"game.join_leave": (d, l) => {
		const session = d.session as
			| { minutes: number; modeMinutes?: Record<string, number>; counts?: unknown }
			| undefined;
		const modes = session?.modeMinutes
			? Object.entries(session.modeMinutes)
					.map(([mode, m]) => `${mode} ${minutes(m)}`)
					.join(", ")
			: undefined;
		return {
			title: d.joined ? "Joined" : "Left",
			color: d.joined ? LogColor.Lift : LogColor.Info,
			lines: [
				row("Player", player(d.userId, l)),
				session && row("Stayed", minutes(session.minutes)),
				row("Modes", modes),
				row("Did", counts(session?.counts)),
			],
		};
	},
	"game.slot_op": (d, l) => ({
		title: `Slot ${d.op}`,
		color: d.op === "refused" || d.error ? LogColor.Failed : LogColor.Info,
		lines: [
			row("Player", player(d.userId, l)),
			row("Slot", d.slot),
			row("Took", typeof d.ms === "number" ? `${d.ms} ms` : undefined),
			row("Size", typeof d.bytes === "number" ? bytes(d.bytes) : undefined),
			row("Characters", d.characters),
			row("Error", d.error),
		],
	}),
	"game.save_export": (d, l) => ({
		title: "Share code made",
		lines: [
			row("Player", player(d.userId, l)),
			row(
				"From",
				d.currentBuild ? `the plot${d.slot !== undefined ? ` (slot ${d.slot})` : ""}` : `slot ${d.slot}`,
			),
			row("Mode", d.mode),
			row("Blocks", d.blockCount),
			row("Public", yesNo(d.isPublic)),
			row("Expires", d.expiration),
			row("Whitelist", (d.whitelist as number[]).length || undefined),
			row("Blacklist", (d.blacklist as number[]).length || undefined),
			row("Content", `\`${clip(String(d.contentHash), 20)}\``),
		],
	}),
	"game.save_import": (d, l) => ({
		title: `Share code ${d.outcome}`,
		color: d.outcome === "imported" ? LogColor.Info : LogColor.Failed,
		lines: [
			row("Player", player(d.userId, l)),
			row("Stage", d.stage),
			row("Reason", d.reason),
			row("Creator", player(d.creatorId, l)),
			row("Mode", d.mode),
			row("Blocks", d.blockCount),
			row("Invalid blocks", d.invalidBlocks || undefined),
			row("Overwrote", yesNo(d.overwrote)),
			d.contentHash !== undefined && row("Content", `\`${clip(String(d.contentHash), 20)}\``),
		],
	}),
	"game.tutorial": (d, l) => ({
		title: `Tutorial ${d.event}: ${d.tutorial}`,
		lines: [
			row("Player", player(d.userId, l)),
			row("Step", d.step !== undefined ? `${d.step}${d.total !== undefined ? ` / ${d.total}` : ""}` : undefined),
			d.firstTime === true && "First time",
		],
	}),
	"game.survey": (d) => ({
		title: `Survey: ${"★".repeat(Number(d.rating))}${"☆".repeat(5 - Number(d.rating))}`,
		lines: [row("Device", d.device), row("Version", d.placeVersion)],
		body: typeof d.text === "string" ? quote(d.text, 1000) : undefined,
	}),
	"game.donation": (d, l) => ({
		title: `Purchase: ${d.robux} Robux`,
		color: LogColor.Lift,
		lines: [
			row("Player", player(d.userId, l)),
			row("Product", d.productId),
			row("Purchase", `\`${d.purchaseId}\``),
		],
	}),
	"game.purchase_prompt": (d, l) => ({
		title: `Purchase prompt ${d.closedPurchased ? "bought" : "closed"}`,
		lines: [
			row("Player", player(d.userId, l)),
			row(d.kind === "pass" ? "Game pass" : "Product", d.id),
			row("Step", d.step !== undefined ? `${d.step}${d.total !== undefined ? ` / ${d.total}` : ""}` : undefined),
			d.firstTime === true && "First time",
		],
	}),
	"game.publish": (d) => ({
		title: `Published version ${d.version}`,
		color: LogColor.System,
		lines: [
			row("Place", d.placeId),
			d.announce === false && "Not announced",
			d.restart === false && "Servers not restarted",
		],
	}),
};

function jsonEmbed(envelope: KafkaEnvelope): EmbedBuilder {
	return new EmbedBuilder()
		.setColor(LogColor.Info)
		.setTitle(envelope.topic)
		.setDescription(block(JSON.stringify(envelope.data ?? null, null, 2), 4000, "json"));
}

const POST_TITLE = 100; // Discord's cap on a thread name
const DEVICES = ["Desktop", "Touch", "Gamepad"];
const SEVERITIES = ["Cosmetic", "Minor", "Severe", "Game-Dead"]; // the game's bugSeverities (shared/Remotes.ts)
const stars = (rating: number) => `${rating}★`;

/** Every tag a gallery of the topic's messages can use, made when it is subscribed so they can be filtered on at once */
export const GALLERY_TAGS: Record<string, string[]> = {
	"game.bug_report": [...SEVERITIES, MODEL_ERROR, ...DEVICES],
	"game.survey": [5, 4, 3, 2, 1].map(stars).concat(DEVICES),
};

/** A gallery post's title and tags for one message: what it is about, then severity, rating and device */
export function galleryPost(envelope: KafkaEnvelope): { title: string; tags: string[] } {
	const d = (envelope.data ?? {}) as Data;
	const tags = [
		typeof d.severity === "string" && d.severity,
		d.modelError === true && MODEL_ERROR,
		typeof d.rating === "number" && stars(d.rating),
		typeof d.device === "string" && d.device,
	].filter((tag): tag is string => typeof tag === "string");
	const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
	let title: string;
	if (envelope.topic === "game.bug_report" && typeof d.topic === "string") title = oneLine(d.topic);
	else if (envelope.topic === "game.survey" && typeof d.rating === "number")
		title = `${"★".repeat(d.rating)}${"☆".repeat(5 - d.rating)} ${typeof d.text === "string" ? oneLine(d.text) : "(no comment)"}`;
	else title = feedEmbed(envelope).data.title ?? envelope.topic;
	return { title: clip(title || envelope.topic, POST_TITLE), tags };
}

/** One message as an embed laid out for its topic; an unknown topic or an unexpected payload shows as JSON */
export function feedEmbed(
	envelope: KafkaEnvelope,
	lookups: FeedLookups = { names: new Map(), images: new Map() },
): EmbedBuilder {
	let embed: EmbedBuilder;
	try {
		const layout = LAYOUTS[envelope.topic]?.((envelope.data ?? {}) as Data, lookups);
		if (!layout) throw new Error("no layout");
		const description = [...layout.lines.filter((line): line is string => typeof line === "string"), layout.body]
			.filter(Boolean)
			.join("\n");
		embed = new EmbedBuilder().setColor(layout.color ?? LogColor.Info).setTitle(clip(layout.title, 256));
		if (description) embed.setDescription(clip(description, 4000));
		if (layout.image) embed.setImage(layout.image);
	} catch {
		embed = jsonEmbed(envelope);
	}
	embed.setTimestamp(envelope.at);
	if (envelope.server) embed.setFooter({ text: `${envelope.server.jobId} · v${envelope.server.placeVersion}` });
	return embed;
}
