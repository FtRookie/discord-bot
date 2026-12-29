import { EmbedBuilder, type Message, type User } from "discord.js";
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

const COMMAND_WORDS = ["verbal", "warn", "mute", "warns"] as const;
type CommandWord = (typeof COMMAND_WORDS)[number];

const SNOWFLAKE = /^<@!?(\d{17,20})>$|^(\d{17,20})$/;

/** The command word and the rest, for a message that starts with !verbal, !warn, !mute or !warns */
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

type Target = { user: User; replied?: Message };

async function targetOf(message: Message, mentioned: string | undefined): Promise<Target> {
	if (message.reference?.messageId) {
		const replied = await message.fetchReference().catch(() => null);
		if (!replied) throw new UserError("The message you replied to is gone.");
		return { user: replied.author, replied };
	}
	if (!mentioned) throw new UserError("Reply to their message, or mention them first.");
	const user = await message.client.users.fetch(mentioned).catch(() => null);
	if (!user) throw new UserError("No such user.");
	return { user };
}

// the command message is deleted afterwards, so answer the replied-to message, or the channel
async function respond(message: Message, replied: Message | undefined, embed: EmbedBuilder, ping?: string) {
	const payload = {
		content: ping ? `<@${ping}>` : undefined,
		embeds: [embed],
		allowedMentions: { users: ping ? [ping] : [] },
	};
	if (replied) {
		const sent = await replied.reply(payload).catch(() => null);
		if (sent) return sent;
	}
	if (!message.channel.isSendable()) throw new UserError("I can't post in this channel.");
	return message.channel.send(payload);
}

async function record(message: Message<true>, kind: "verbal" | "warn", rest: string): Promise<void> {
	const { id, rest: reasonText } = message.reference?.messageId ? { id: undefined, rest } : splitTarget(rest);
	const { user, replied } = await targetOf(message, id);
	if (user.bot) throw new UserError("Bots can't be warned.");
	if (user.id === message.author.id) throw new UserError("You can't warn yourself.");
	const reason = reasonText || (kind === "verbal" ? "Verbal warning" : "");
	if (!reason) throw new UserError("Give a reason: `!warn @user reason`.");
	if (reason.length > MAX_REASON) throw new UserError(`Keep the reason under ${MAX_REASON} characters.`);

	const at = Date.now();
	const caseId = addWarn({
		discordId: user.id,
		kind,
		reason,
		moderatorId: message.author.id,
		at,
		messageUrl: replied?.url ?? null,
	});
	const strikes = activeWarns(user.id, at).filter(isStrike).length;
	const outcome = await escalate(message, user, strikes, caseId);
	const embed = new EmbedBuilder()
		.setColor(outcome.color ?? LogColor.Warning)
		.setTitle(`⚠️ ${KIND_LABEL[kind]} · Case #${caseId}`)
		.setDescription(
			`<@${user.id}>, you have received a ${KIND_LABEL[kind].toLowerCase()}.\n**Reason:** ${reason}\n` +
				`**Strike** ${strikes} in the last ${Config.warns.expiryMs / 86_400_000} days${outcome.line ? `\n${outcome.line}` : ""}`,
		);
	const sent = await respond(message, replied, embed, user.id);
	const url = replied?.url ?? sent.url;
	if (!replied) setCaseUrl(caseId, sent.url);
	if (outcome.caseId !== undefined) setCaseUrl(outcome.caseId, url);
	await logEvent(
		`${KIND_LABEL[kind]} · Case #${caseId}`,
		outcome.color ?? LogColor.Warning,
		[
			`${who(user)} by ${who(message.author)} in <#${message.channelId}>`,
			`**Strike** ${strikes}`,
			...(outcome.line ? [outcome.line] : []),
			`**Message** ${url}`,
		],
		reason,
	);
}

type Outcome = { line?: string; caseId?: number; color?: number };

async function escalate(message: Message<true>, user: User, strikes: number, strikeCase: number): Promise<Outcome> {
	const punishment = punishmentFor(strikes);
	if (punishment.kind === "none") return {};
	const reason = `Strike ${strikes} (case #${strikeCase})`;
	const failed = (why: string): Outcome => ({
		line: `**Couldn't apply ${punishmentText(punishment)}:** ${why}`,
		color: LogColor.Failed,
	});
	const member = await message.guild.members.fetch(user.id).catch(() => null);
	const entry = (kind: "mute" | "ban", text: string) =>
		addWarn({
			discordId: user.id,
			kind,
			reason: text,
			moderatorId: message.client.user.id,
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
		await message.guild.bans.create(user.id, { reason });
	} catch (err) {
		console.error(`[warns] banning ${user.tag} failed:`, err);
		return failed("Discord refused the ban.");
	}
	const caseId = entry("ban", reason);
	return { line: `🔨 **Banned** permanently · Case #${caseId}`, caseId, color: LogColor.Ban };
}

async function mute(message: Message, rest: string): Promise<void> {
	const { id, rest: afterTarget } = message.reference?.messageId ? { id: undefined, rest } : splitTarget(rest);
	const [durationText = "", ...reasonWords] = afterTarget.split(/\s+/);
	const reason = reasonWords.join(" ").trim();
	if (!durationText || !reason) throw new UserError("Use `!mute @user 1h reason`, or reply with `!mute 1h reason`.");
	if (reason.length > MAX_REASON) throw new UserError(`Keep the reason under ${MAX_REASON} characters.`);
	const seconds = parseDurationSeconds(durationText);
	if (seconds > MAX_TIMEOUT_SECONDS) throw new UserError("Discord caps a timeout at 28 days.");

	const { user, replied } = await targetOf(message, id);
	if (user.bot) throw new UserError("Bots can't be muted.");
	if (user.id === message.author.id) throw new UserError("You can't mute yourself.");
	const member = await message.guild?.members.fetch(user.id).catch(() => null);
	if (!member) throw new UserError(`<@${user.id}> isn't in the server.`);
	if (!member.moderatable)
		throw new UserError("I can't mute them: they own the server, are an admin, or outrank me.");

	await member.timeout(seconds * 1000, clip(`${reason} (by ${message.author.tag})`, 512)); // audit log reason limit
	const at = Date.now();
	const until = at + seconds * 1000;
	const length = formatDuration(String(seconds));
	const caseId = addWarn({
		discordId: user.id,
		kind: "mute",
		reason: `${reason} (${length})`,
		moderatorId: message.author.id,
		at,
		messageUrl: replied?.url ?? null,
	});
	const embed = new EmbedBuilder()
		.setColor(LogColor.Remove)
		.setTitle(`🔇 Muted · Case #${caseId}`)
		.setDescription(`<@${user.id}> has been muted for ${length}, until ${when(until)}.\n**Reason:** ${reason}`);
	const sent = await respond(message, replied, embed, user.id);
	if (!replied) setCaseUrl(caseId, sent.url);
	await logEvent(
		`Muted · Case #${caseId}`,
		LogColor.Remove,
		[
			`${who(user)} by ${who(message.author)} in <#${message.channelId}>`,
			`**Until** ${when(until)} (${when(until, "R")})`,
			`**Active on record** ${activeWarns(user.id, at).length}`,
			`**Message** ${replied?.url ?? sent.url}`,
		],
		reason,
	);
}

async function list(message: Message, rest: string): Promise<void> {
	const { id } = splitTarget(rest);
	const { user } = await targetOf(message, id);
	await respond(message, undefined, warnsEmbed(user, activeWarns(user.id)));
}

/** Handles !verbal, !warn, !mute and !warns from a moderator; true when the message was one, so nothing else answers it */
export async function handleWarnCommand(message: Message): Promise<boolean> {
	const command = parseWarnCommand(message.content);
	if (!command || !message.inGuild()) return false;
	if (!can(message.author.id, Perms.Moderate)) return true;

	try {
		if (command.word === "warns") await list(message, command.rest);
		else if (command.word === "mute") await mute(message, command.rest);
		else await record(message, command.word, command.rest);
	} catch (err) {
		if (!(err instanceof UserError)) console.error(`[warns] !${command.word} failed:`, err);
		const embed = new EmbedBuilder()
			.setColor(LogColor.Failed)
			.setDescription(err instanceof UserError ? err.message : "Something went wrong; it was logged.");
		await respond(message, undefined, embed).catch(() => {});
	}
	await message.delete().catch(() => {});
	return true;
}
