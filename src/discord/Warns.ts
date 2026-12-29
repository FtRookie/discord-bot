import {
	AttachmentBuilder,
	type ChatInputCommandInteraction,
	EmbedBuilder,
	type Guild,
	type Message,
	type SendableChannels,
	type User,
} from "discord.js";
import { Config } from "@/Config.ts";
import { clip, LogColor, logEvent, when, who } from "@/discord/Log.ts";
import { can, Perms } from "@/discord/Permissions.ts";
import { db } from "@/util/Database.ts";
import { UserError } from "@/util/Errors.ts";
import { formatDuration, parseDurationSeconds } from "@/util/Time.ts";

db.run(`
	CREATE TABLE IF NOT EXISTS warns (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		discordId TEXT NOT NULL,
		kind TEXT NOT NULL,
		reason TEXT NOT NULL,
		moderatorId TEXT NOT NULL,
		at INTEGER NOT NULL,
		messageUrl TEXT
	);
	CREATE INDEX IF NOT EXISTS warns_discordId ON warns (discordId, at);
`);

type WarnKind = "verbal" | "warn" | "mute" | "ban";

type Warn = {
	id: number;
	discordId: string;
	kind: WarnKind;
	reason: string;
	moderatorId: string;
	at: number;
	messageUrl: string | null;
};

const KIND_LABEL: Record<WarnKind, string> = { verbal: "Verbal warning", warn: "Warning", mute: "Mute", ban: "Ban" };

const isStrike = (warn: Warn) => warn.kind === "verbal" || warn.kind === "warn";

type Punishment = { kind: "none" } | { kind: "mute"; ms: number } | { kind: "ban" };

/** What the given count of active strikes earns */
export function punishmentFor(strikes: number): Punishment {
	const steps = Config.warns.muteStepsMs;
	if (strikes <= 1) return { kind: "none" };
	const ms = steps[strikes - 2];
	return ms === undefined ? { kind: "ban" } : { kind: "mute", ms };
}

const punishmentText = (punishment: Punishment) =>
	punishment.kind === "mute"
		? `a ${formatDuration(String(punishment.ms / 1000))} mute`
		: punishment.kind === "ban"
			? "a permanent ban"
			: "nothing";

/** Puts an entry on a member's record; returns its case number */
export function addWarn(entry: Omit<Warn, "id">): number {
	const { lastInsertRowid } = db
		.query(`INSERT INTO warns (discordId, kind, reason, moderatorId, at, messageUrl) VALUES (?, ?, ?, ?, ?, ?)`)
		.run(entry.discordId, entry.kind, entry.reason, entry.moderatorId, entry.at, entry.messageUrl);
	return Number(lastInsertRowid);
}

function setCaseUrl(id: number, url: string): void {
	db.query(`UPDATE warns SET messageUrl = ? WHERE id = ?`).run(url, id);
}

/** A member's entries from the last Config.warns.expiryMs, newest first */
export function activeWarns(discordId: string, now = Date.now()): Warn[] {
	return db
		.query(`SELECT * FROM warns WHERE discordId = ? AND at > ? ORDER BY at DESC`)
		.all(discordId, now - Config.warns.expiryMs) as Warn[];
}

const MAX_REASON = 500;
const MAX_TIMEOUT_SECONDS = 28 * 86400; // Discord's cap on communication_disabled_until
const MAX_LIST_CHARS = 3900; // under the embed description's 4,096, with room for the "… and N more" line

/** One embed listing a member's active record */
export function warnsEmbed(user: Pick<User, "id" | "tag">, warns: Warn[]): EmbedBuilder {
	const embed = new EmbedBuilder()
		.setColor(warns.length ? LogColor.Warning : LogColor.Info)
		.setTitle(`Record of ${user.tag}`)
		.setFooter({ text: `Entries expire after ${Config.warns.expiryMs / 86_400_000} days` });
	if (warns.length === 0) return embed.setDescription(`<@${user.id}> has no active warnings.`);

	let description = "";
	let shown = 0;
	for (const warn of warns) {
		const link = warn.messageUrl ? ` · [message](${warn.messageUrl})` : "";
		const block =
			`**#${warn.id} ${KIND_LABEL[warn.kind]}** by <@${warn.moderatorId}> ${when(warn.at, "R")}` +
			` · expires ${when(warn.at + Config.warns.expiryMs, "R")}${link}\n> ${clip(warn.reason, 300)}`;
		const next = description ? `${description}\n\n${block}` : block;
		if (next.length > MAX_LIST_CHARS) break;
		description = next;
		shown++;
	}
	const hidden = warns.length - shown;
	const counts = (["verbal", "warn", "mute", "ban"] as const)
		.map((kind) => [kind, warns.filter((w) => w.kind === kind).length] as const)
		.filter(([, n]) => n > 0)
		.map(([kind, n]) => `${n} ${KIND_LABEL[kind].toLowerCase()}${n === 1 ? "" : "s"}`);
	const strikes = warns.filter(isStrike).length;
	const summary = `${counts.join(", ")}\n**Strikes:** ${strikes} · the next earns ${punishmentText(punishmentFor(strikes + 1))}`;
	return embed.setDescription(
		`<@${user.id}>: ${summary}\n\n${description}${hidden > 0 ? `\n\n… and ${hidden} more` : ""}`,
	);
}

/** Where a moderation action happens: the public embed goes to `replied` when given, else to `channel` */
export type WarnContext = { guild: Guild; channel: SendableChannels; moderator: User; replied?: Message };

const JUDGMENT_GIF = `${import.meta.dir}/../../assets/judgment.gif`;

async function post(ctx: WarnContext, embed: EmbedBuilder, ping: string): Promise<Message> {
	const payload = {
		content: `<@${ping}>`,
		embeds: [embed.setImage("attachment://judgment.gif")],
		files: [new AttachmentBuilder(JUDGMENT_GIF, { name: "judgment.gif" })],
		allowedMentions: { users: [ping] },
	};
	if (ctx.replied) {
		const sent = await ctx.replied.reply(payload).catch(() => null);
		if (sent) return sent;
	}
	return ctx.channel.send(payload);
}

function checkTarget(ctx: WarnContext, user: User, verb: string): void {
	if (user.bot) throw new UserError(`Bots can't be ${verb}.`);
	if (user.id === ctx.moderator.id) throw new UserError(`You can't ${verb.replace(/d$/, "")} yourself.`);
}

function checkReason(reason: string): void {
	if (reason.length > MAX_REASON) throw new UserError(`Keep the reason under ${MAX_REASON} characters.`);
}

/** Records a verbal or warn as a strike, applies what the strike count earns, posts and logs it; returns the case */
export async function giveWarning(
	ctx: WarnContext,
	user: User,
	kind: "verbal" | "warn",
	reasonText: string,
): Promise<number> {
	checkTarget(ctx, user, "warned");
	const reason = reasonText || (kind === "verbal" ? "Verbal warning" : "");
	if (!reason) throw new UserError("Give a reason.");
	checkReason(reason);

	const at = Date.now();
	const caseId = addWarn({
		discordId: user.id,
		kind,
		reason,
		moderatorId: ctx.moderator.id,
		at,
		messageUrl: ctx.replied?.url ?? null,
	});
	const strikes = activeWarns(user.id, at).filter(isStrike).length;
	const outcome = await escalate(ctx.guild, user, strikes, caseId);
	const embed = new EmbedBuilder()
		.setColor(outcome.color ?? LogColor.Warning)
		.setTitle(`⚠️ ${KIND_LABEL[kind]} · Case #${caseId}`)
		.setDescription(
			`<@${user.id}>, you have received a ${KIND_LABEL[kind].toLowerCase()}.\n**Reason:** ${reason}\n` +
				`**Strike** ${strikes} in the last ${Config.warns.expiryMs / 86_400_000} days${outcome.line ? `\n${outcome.line}` : ""}`,
		);
	const sent = await post(ctx, embed, user.id);
	const url = ctx.replied?.url ?? sent.url;
	if (!ctx.replied) setCaseUrl(caseId, sent.url);
	if (outcome.caseId !== undefined) setCaseUrl(outcome.caseId, url);
	await logEvent(
		`${KIND_LABEL[kind]} · Case #${caseId}`,
		outcome.color ?? LogColor.Warning,
		[
			`${who(user)} by ${who(ctx.moderator)} in <#${ctx.channel.id}>`,
			`**Strike** ${strikes}`,
			...(outcome.line ? [outcome.line] : []),
			`**Message** ${url}`,
		],
		reason,
	);
	return caseId;
}

type Outcome = { line?: string; caseId?: number; color?: number };

async function escalate(guild: Guild, user: User, strikes: number, strikeCase: number): Promise<Outcome> {
	const punishment = punishmentFor(strikes);
	if (punishment.kind === "none") return {};
	const reason = `Strike ${strikes} (case #${strikeCase})`;
	const failed = (why: string): Outcome => ({
		line: `**Couldn't apply ${punishmentText(punishment)}:** ${why}`,
		color: LogColor.Failed,
	});
	const member = await guild.members.fetch(user.id).catch(() => null);
	const entry = (kind: "mute" | "ban", text: string) =>
		addWarn({
			discordId: user.id,
			kind,
			reason: text,
			moderatorId: guild.client.user.id,
			at: Date.now(),
			messageUrl: null,
		});

	if (punishment.kind === "mute") {
		if (!member) return failed("they aren't in the server.");
		if (!member.moderatable) return failed("they own the server, are an admin, or outrank me.");
		try {
			await member.timeout(punishment.ms, reason);
		} catch (err) {
			console.error(`[warns] timing out ${user.tag} failed:`, err);
			return failed("Discord refused the timeout.");
		}
		const length = formatDuration(String(punishment.ms / 1000));
		const until = Date.now() + punishment.ms;
		const caseId = entry("mute", `${reason} (${length})`);
		return {
			line: `🔇 **Muted** for ${length}, until ${when(until)} · Case #${caseId}`,
			caseId,
			color: LogColor.Remove,
		};
	}

	if (member && !member.bannable) return failed("they own the server, are an admin, or outrank me.");
	try {
		await guild.bans.create(user.id, { reason });
	} catch (err) {
		console.error(`[warns] banning ${user.tag} failed:`, err);
		return failed("Discord refused the ban.");
	}
	const caseId = entry("ban", reason);
	return { line: `🔨 **Banned** permanently · Case #${caseId}`, caseId, color: LogColor.Ban };
}

/** A mute length from text like 30m or 1w2d, within Discord's timeout cap */
export function muteSeconds(text: string): number {
	const seconds = parseDurationSeconds(text);
	if (seconds > MAX_TIMEOUT_SECONDS) throw new UserError("Discord caps a timeout at 28 days.");
	return seconds;
}

/** Times a member out and puts it on their record (not a strike), posts and logs it; returns the case */
export async function giveMute(ctx: WarnContext, user: User, seconds: number, reason: string): Promise<number> {
	checkTarget(ctx, user, "muted");
	if (!reason) throw new UserError("Give a reason.");
	checkReason(reason);
	const member = await ctx.guild.members.fetch(user.id).catch(() => null);
	if (!member) throw new UserError(`<@${user.id}> isn't in the server.`);
	if (!member.moderatable)
		throw new UserError("I can't mute them: they own the server, are an admin, or outrank me.");

	await member.timeout(seconds * 1000, clip(`${reason} (by ${ctx.moderator.tag})`, 512)); // audit log reason limit
	const at = Date.now();
	const until = at + seconds * 1000;
	const length = formatDuration(String(seconds));
	const caseId = addWarn({
		discordId: user.id,
		kind: "mute",
		reason: `${reason} (${length})`,
		moderatorId: ctx.moderator.id,
		at,
		messageUrl: ctx.replied?.url ?? null,
	});
	const embed = new EmbedBuilder()
		.setColor(LogColor.Remove)
		.setTitle(`🔇 Muted · Case #${caseId}`)
		.setDescription(`<@${user.id}> has been muted for ${length}, until ${when(until)}.\n**Reason:** ${reason}`);
	const sent = await post(ctx, embed, user.id);
	if (!ctx.replied) setCaseUrl(caseId, sent.url);
	await logEvent(
		`Muted · Case #${caseId}`,
		LogColor.Remove,
		[
			`${who(user)} by ${who(ctx.moderator)} in <#${ctx.channel.id}>`,
			`**Until** ${when(until)} (${when(until, "R")})`,
			`**Message** ${ctx.replied?.url ?? sent.url}`,
		],
		reason,
	);
	return caseId;
}

/** Takes a case off the record and logs what it was; a mute or ban it records stays in force */
export async function removeCase(id: number, moderator: User, reason: string): Promise<Warn> {
	checkReason(reason);
	const warn = db.query(`DELETE FROM warns WHERE id = ? RETURNING *`).get(id) as Warn | null;
	if (!warn) throw new UserError(`There is no case #${id}.`);
	await logEvent(
		`Removed case #${id}`,
		LogColor.Lift,
		[
			`**${KIND_LABEL[warn.kind]}** on <@${warn.discordId}> (${warn.discordId}), given by <@${warn.moderatorId}> ${when(warn.at)}`,
			`**Removed by** ${who(moderator)}`,
			...(reason ? [`**Why** ${reason}`] : []),
		],
		warn.reason,
	);
	return warn;
}

/** The case number in "12" or "#12" */
export function parseCaseId(text: string): number {
	const id = Number(text.trim().replace(/^#/, ""));
	if (!Number.isInteger(id) || id <= 0) throw new UserError("Give a case number, like `#12`.");
	return id;
}

/** The confirmation for a removed case */
export const removedEmbed = (warn: Warn) =>
	new EmbedBuilder()
		.setColor(LogColor.Lift)
		.setDescription(
			`Removed case #${warn.id}: the ${KIND_LABEL[warn.kind].toLowerCase()} on <@${warn.discordId}>.` +
				(warn.kind === "mute" || warn.kind === "ban"
					? `\n-# The ${warn.kind} itself is still in force; lift it in Discord.`
					: ""),
		);

const COMMAND_WORDS = ["verbal", "warn", "mute", "warns", "unwarn"] as const;
type CommandWord = (typeof COMMAND_WORDS)[number];

const SNOWFLAKE = /^<@!?(\d{17,20})>$|^(\d{17,20})$/;

/** The command word and the rest, for a message that starts with one of the ! moderation commands */
export function parseWarnCommand(content: string): { word: CommandWord; rest: string } | undefined {
	const match = content.trim().match(/^!(\w+)(?:\s+([\s\S]*))?$/);
	const word = match?.[1]?.toLowerCase();
	if (!COMMAND_WORDS.includes(word as CommandWord)) return undefined;
	return { word: word as CommandWord, rest: match?.[2]?.trim() ?? "" };
}

/** A leading <@id> or raw ID, and the text after it */
export function splitTarget(rest: string): { id?: string; rest: string } {
	const [first = "", ...others] = rest.split(/\s+/);
	const match = first.match(SNOWFLAKE);
	if (!match) return { rest };
	return { id: match[1] ?? match[2], rest: others.join(" ").trim() };
}

// a reply names its target, so the text is all reason; otherwise the target leads it
async function targetOf(message: Message, rest: string): Promise<{ user: User; replied?: Message; rest: string }> {
	if (message.reference?.messageId) {
		const replied = await message.fetchReference().catch(() => null);
		if (!replied) throw new UserError("The message you replied to is gone.");
		return { user: replied.author, replied, rest };
	}
	const { id, rest: after } = splitTarget(rest);
	if (!id) throw new UserError("Reply to their message, or mention them first.");
	const user = await message.client.users.fetch(id).catch(() => null);
	if (!user) throw new UserError("No such user.");
	return { user, rest: after };
}

async function runWord(message: Message<true>, channel: SendableChannels, word: CommandWord, rest: string) {
	const reply = (embed: EmbedBuilder) => channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
	if (word === "unwarn") {
		const [idText = "", ...why] = rest.split(/\s+/);
		await reply(removedEmbed(await removeCase(parseCaseId(idText), message.author, why.join(" "))));
		return;
	}
	const target = await targetOf(message, rest);
	if (word === "warns") {
		await reply(warnsEmbed(target.user, activeWarns(target.user.id)));
		return;
	}
	const ctx: WarnContext = { guild: message.guild, channel, moderator: message.author, replied: target.replied };
	if (word === "mute") {
		const [durationText = "", ...reasonWords] = target.rest.split(/\s+/);
		const reason = reasonWords.join(" ").trim();
		if (!durationText || !reason)
			throw new UserError("Use `!mute @user 1h reason`, or reply with `!mute 1h reason`.");
		await giveMute(ctx, target.user, muteSeconds(durationText), reason);
		return;
	}
	await giveWarning(ctx, target.user, word, target.rest);
}

/** Handles the ! moderation commands from a moderator; true when the message was one, so nothing else answers it */
export async function handleWarnCommand(message: Message): Promise<boolean> {
	const command = parseWarnCommand(message.content);
	if (!command || !message.inGuild()) return false;
	if (!can(message.author.id, Perms.Moderate)) return true;
	const channel = message.channel;
	if (!channel.isSendable()) return true;

	try {
		await runWord(message, channel, command.word, command.rest);
	} catch (err) {
		if (!(err instanceof UserError)) console.error(`[warns] !${command.word} failed:`, err);
		const embed = new EmbedBuilder()
			.setColor(LogColor.Failed)
			.setDescription(err instanceof UserError ? err.message : "Something went wrong; it was logged.");
		await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
	}
	await message.delete().catch(() => {}); // after the answer, which replies to the target's message, not this one
	return true;
}

/** The context for a slash command; its public embed goes to the channel, as the reply itself is ephemeral */
export function slashContext(interaction: ChatInputCommandInteraction): WarnContext {
	const { guild, channel } = interaction;
	if (!guild || !channel?.isSendable()) throw new UserError("Run this in a server channel I can post in.");
	return { guild, channel, moderator: interaction.user };
}
