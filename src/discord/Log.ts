import {
	ActionRowBuilder,
	AttachmentBuilder,
	ButtonBuilder,
	ButtonStyle,
	type Client,
	EmbedBuilder,
	Events,
	MessageFlags,
	type User,
} from "discord.js";
import { clearState, getState, setState } from "@/util/Database.ts";

const KEY = "log-channel";

let channelId = getState(KEY);
let client: Client;

export function logChannel(): string | undefined {
	return channelId;
}

export function setLogChannel(id: string | undefined): void {
	channelId = id;
	if (id) setState(KEY, id);
	else clearState(KEY);
}

/** Embed color by how heavy the action was. */
export const LogColor = {
	Ban: 0xed4245, // red: bans
	Remove: 0xe67e22, // orange: kicks, timeouts, deleted messages
	Change: 0xfee75c, // yellow: edited messages, config and announcements
	Lift: 0x57f287, // green: unbans, a punishment ending
	System: 0x5865f2, // blurple: the bot acting on its own (rollouts, restarts)
	Info: 0x99aab5, // gray: read-only commands
	Alert: 0x992d22, // dark red: the game in trouble (database down, anticheat, a struggling server)
	Warning: 0xf0b232, // amber: worth a look, not urgent (loud audio)
	Failed: 0xeb459e, // pink: anything that didn't go through; not red, so it can't pass for a ban
} as const;

/** Discord timestamp, rendered in each reader's timezone. */
export const when = (ms: number, format: "f" | "t" | "R" = "f") => `<t:${Math.floor(ms / 1000)}:${format}>`;

export const who = (user: Pick<User, "id" | "tag">) => `<@${user.id}> (${user.tag}, ${user.id})`;

export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const USER_ID_BUTTON = "log:user-id:"; // embed IDs can't be selected on mobile

export function buttons(authorId: string | undefined, jump?: string, jumpLabel = "Jump") {
	const row = new ActionRowBuilder<ButtonBuilder>();
	if (authorId) {
		row.addComponents(
			new ButtonBuilder()
				.setCustomId(`${USER_ID_BUTTON}${authorId}`)
				.setLabel("Get User ID")
				.setStyle(ButtonStyle.Secondary),
		);
	}
	if (jump) row.addComponents(new ButtonBuilder().setURL(jump).setLabel(jumpLabel).setStyle(ButtonStyle.Link));
	return [row];
}

/** Posts to the /log channel and never throws; `ping` goes outside the embed, where mentions never notify. */
export async function log(
	embed: EmbedBuilder,
	components: ActionRowBuilder<ButtonBuilder>[] = [],
	ping?: string | readonly string[],
	files: AttachmentBuilder[] = [],
): Promise<void> {
	if (!channelId || !client) return;
	const pinged = ping === undefined ? [] : typeof ping === "string" ? [ping] : [...ping];
	try {
		const channel = await client.channels.fetch(channelId);
		if (!channel?.isSendable()) throw new Error("not a channel the bot can send to");
		await channel.send({
			content: pinged.length > 0 ? pinged.map((id) => `<@${id}>`).join(" ") : undefined,
			embeds: [embed],
			components,
			files,
			allowedMentions: { parse: [], users: pinged },
		});
	} catch (err) {
		console.error(`[log] posting to ${channelId} failed:`, err);
	}
}

export function startLog(c: Client): void {
	client = c;
	client.on(Events.InteractionCreate, async (interaction) => {
		if (!interaction.isButton() || !interaction.customId.startsWith(USER_ID_BUTTON)) return;
		const id = interaction.customId.slice(USER_ID_BUTTON.length);
		// not cache-only: the user may have left or been banned since the entry was posted
		const user = await client.users.fetch(id).catch(() => null);
		const name = user
			? `**@${user.username}**${user.globalName && user.globalName !== user.username ? ` (${user.globalName})` : ""}`
			: "*unknown user*";
		await interaction
			.reply({ content: `${name}\n${id}`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } })
			.catch(() => {});
	});
}

/** Logs an event with no message behind it; `detail` becomes its own paragraph, `ping` is as in log(), `png` its image. */
export async function logEvent(
	title: string,
	color: number,
	lines: string[],
	detail?: string,
	ping?: string | readonly string[],
	png?: Uint8Array,
): Promise<void> {
	const parts = [...lines];
	if (detail) parts.push("", clip(detail, 1500), "");
	parts.push(`**At** ${when(Date.now())}`);
	const embed = new EmbedBuilder().setColor(color).setTitle(title).setDescription(parts.join("\n"));
	if (!png) return log(embed, [], ping);
	embed.setImage("attachment://event.png");
	await log(embed, [], ping, [new AttachmentBuilder(Buffer.from(png), { name: "event.png" })]);
}
