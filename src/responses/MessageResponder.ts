import type { Message } from "discord.js";
import { Config } from "@/Config.ts";
import { verifyAttempt } from "@/discord/ChatVerify.ts";
import { LogColor, logEvent, when, who } from "@/discord/Log.ts";
import { breaksMediaOnly } from "@/discord/MediaOnly.ts";
import { Perms, permsOf } from "@/discord/Permissions.ts";
import { handleWarnCommand } from "@/discord/Warns.ts";
import type { PhraseRule } from "@/responses/PhraseResponses.ts";
import { matchPhrase, mentionRule, onCooldown, shouldTimeout, startCooldown } from "@/responses/PhraseResponses.ts";
import { Reactions } from "@/responses/Reactions.ts";
import { Replies } from "@/responses/Replies.ts";
import { MatchPreset, matches } from "@/util/StringMatch.ts";

const REPLY_MENTIONS = { parse: [], repliedUser: true } as const; // no role or @everyone pings, still notify the author

async function timeout(message: Message, reason: string): Promise<void> {
	const member = message.member;
	// logged: a silently failed timeout looks like one that never triggered
	const failed = (why: string) =>
		logEvent("Timeout failed", LogColor.Failed, [`${who(message.author)} in <#${message.channelId}>`, why], reason);
	if (!member) {
		console.warn(`[phrase] no member on the message from ${message.author.tag}, so no timeout`);
		await failed("No member on the message.");
		return;
	}
	if (!member.moderatable) {
		console.warn(
			`[phrase] cannot time out ${message.author.tag}: they own the guild, are an admin, outrank the bot, ` +
				"or the bot is missing Moderate Members",
		);
		await failed("They own the server, are an admin, outrank the bot, or the bot is missing Moderate Members.");
		return;
	}
	const until = Date.now() + Config.phrase.timeoutMs;
	try {
		await member.timeout(Config.phrase.timeoutMs, reason);
	} catch (err) {
		console.error(`[phrase] timing out ${message.author.tag} failed:`, err);
		await failed(`Discord refused: ${err instanceof Error ? err.message : String(err)}`);
		return;
	}
	await logEvent(
		"Timed out",
		LogColor.Remove,
		[`${who(message.author)} in <#${message.channelId}>`, `**Until** ${when(until)} (${when(until, "R")})`],
		reason,
	);
}

async function enhanceEmoji(message: Message): Promise<boolean> {
	if (!message.reference?.messageId) return false;
	if (!message.content.toLowerCase().replace(/\p{P}/gu, "").includes("jarvis enhance")) return false;
	if ((permsOf(message.author.id) & (Perms.Owner | Perms.Inspect)) === 0) return false;

	const referenced = await message.fetchReference().catch(() => null);
	const emoji = referenced?.content.match(/<(a)?:\w+:(\d+)>/); // <:name:id>, or animated <a:name:id>
	if (!emoji?.[2]) return false;
	// a bare CDN link embeds larger than the inline emoji, and a gif stays animated
	const url = `https://cdn.discordapp.com/emojis/${emoji[2]}.${emoji[1] === "a" ? "gif" : "png"}`;
	await message.reply({ content: url, allowedMentions: { parse: [] } }).catch(() => {});
	return true;
}

export async function respondToMessage(message: Message): Promise<void> {
	if (message.author.bot || !message.client.user) return;
	if (breaksMediaOnly(message)) return; // enforceMediaOnly deletes it
	if (verifyAttempt(message.content)) return; // verifyFromChat deletes it

	if (await handleWarnCommand(message)) return;
	if (await enhanceEmoji(message)) return;

	// reactions stack with whatever reply follows
	for (const { match, value: emoji } of Reactions.items) {
		if (matches(message.content, match, MatchPreset.soft).hits > 0) await message.react(emoji).catch(() => {});
	}

	const respond = async (rule: PhraseRule) => {
		// still consumes the message, so a later rule can't answer it mid-cooldown
		if (onCooldown(rule, message.author.id)) return;

		if (shouldTimeout(rule, message.author.id)) {
			if (rule.timeout === false) return; // rate limited, but this rule doesn't punish
			await timeout(message, rule.timeoutReason ?? "Spamming a phrase-response");
			if (rule.timeoutResponse) {
				await message.reply({ content: rule.timeoutResponse, allowedMentions: REPLY_MENTIONS }).catch(() => {});
			}
			return;
		}

		await message.reply({ content: rule.response, allowedMentions: REPLY_MENTIONS }).catch(() => {});
		startCooldown(rule, message.author.id);
	};

	// a direct ping outranks text rules; has() also counts @everyone, role and reply pings unless ignored
	if (
		message.mentions.has(message.client.user, { ignoreRoles: true, ignoreEveryone: true, ignoreRepliedUser: true })
	) {
		const mention = mentionRule();
		if (mention) return await respond(mention);
	}

	const rule = matchPhrase(message.content);
	if (rule) return await respond(rule);

	const hit = Replies.items.find((r) => matches(message.content, r.match, MatchPreset.soft).hits > 0);
	if (hit) await message.reply({ content: hit.value, allowedMentions: REPLY_MENTIONS }).catch(() => {});
}
