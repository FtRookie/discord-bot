import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	type Client,
	EmbedBuilder,
	Events,
	MessageFlags,
	type User,
} from "discord.js";
import { ClearState, GetState, SetState } from "../util/Database.ts";

const KEY = "log-channel";

let channelId = GetState(KEY);
let client: Client;

export function LogChannel(): string | undefined {
	return channelId;
}

export function SetLogChannel(id: string | undefined): void {
	channelId = id;
	if (id) SetState(KEY, id);
	else ClearState(KEY);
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
	Failed: 0xeb459e, // pink: anything that didn't go through — kept apart from red so it can't pass for a ban
} as const;

/** Discord timestamp, rendered in each reader's timezone. */
export const When = (ms: number, format: "f" | "R" = "f") => `<t:${Math.floor(ms / 1000)}:${format}>`;

export const Who = (user: Pick<User, "id" | "tag">) => `<@${user.id}> (${user.tag}, ${user.id})`;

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

/**
 * Post to the /log channel. Never throws; failures go to the console.
 * `ping`: user id to notify, outside the embed since mentions inside one never notify.
 */
export async function Log(
	embed: EmbedBuilder,
	components: ActionRowBuilder<ButtonBuilder>[] = [],
	ping?: string,
): Promise<void> {
	if (!channelId || !client) return;
	try {
		const channel = await client.channels.fetch(channelId);
		if (!channel?.isSendable()) throw new Error("not a channel the bot can send to");
		await channel.send({
			content: ping ? `<@${ping}>` : undefined,
			embeds: [embed],
			components,
			allowedMentions: { parse: [], users: ping ? [ping] : [] },
		});
	} catch (err) {
		console.error(`[log] posting to ${channelId} failed:`, err);
	}
}

export function StartLog(c: Client): void {
	client = c;
	client.on(Events.InteractionCreate, async (interaction) => {
		if (!interaction.isButton() || !interaction.customId.startsWith(USER_ID_BUTTON)) return;
		const id = interaction.customId.slice(USER_ID_BUTTON.length);
		// fetched rather than cached-only: the user may have left or been banned since the entry was posted
		const user = await client.users.fetch(id).catch(() => null);
		const name = user
			? `**@${user.username}**${user.globalName && user.globalName !== user.username ? ` (${user.globalName})` : ""}`
			: "*unknown user*";
		// the ID on a line of its own, so it's easy to select
		await interaction
			.reply({ content: `${name}\n${id}`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } })
			.catch(() => {});
	});
}

/** One-off event with no message behind it. `detail` follows as its own paragraph; `ping` as in Log. */
export async function LogEvent(
	title: string,
	color: number,
	lines: string[],
	detail?: string,
	ping?: string,
): Promise<void> {
	const parts = [...lines];
	if (detail) parts.push("", clip(detail, 1500), "");
	parts.push(`**At** ${When(Date.now())}`);
	await Log(new EmbedBuilder().setColor(color).setTitle(title).setDescription(parts.join("\n")), [], ping);
}
