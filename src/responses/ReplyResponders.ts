import type { Message } from "discord.js";
import { Perms, permsOf } from "../discord/Permissions.ts";

// A reply whose text contains `match` gets a response computed from the message it replies to — which is what
// separates these from Replies.ts, where a keyword maps to static text.
type ReplyResponder = {
	match: string;
	allow: number; // the triggering user must hold at least one of these bits (Permissions.ts)
	respond: (reply: Message, referenced: Message) => Promise<boolean>;
};

// first custom emoji in a message: <:name:id>, or animated <a:name:id>
const CUSTOM_EMOJI = /<(a)?:\w+:(\d+)>/;

async function enhanceEmoji(reply: Message, referenced: Message): Promise<boolean> {
	const match = referenced.content.match(CUSTOM_EMOJI);
	if (!match) return false;
	const animated = match[1] === "a";
	const id = match[2];
	if (!id) return false;

	// Discord embeds a bare CDN link at image size, larger than the inline emoji; no re-encode, gif stays animated
	const url = `https://cdn.discordapp.com/emojis/${id}.${animated ? "gif" : "png"}`;
	await reply.reply({ content: url, allowedMentions: { parse: [] } }).catch(() => {});
	return true;
}

const responders: ReplyResponder[] = [
	{ match: "jarvis enhance", allow: Perms.Owner | Perms.Inspect, respond: enhanceEmoji },
];

// strips Unicode punctuation, so "Jarvis, enhance!" still matches "jarvis enhance"
const strip = (text: string) => text.replace(/\p{P}/gu, "");

// true when handled, so the caller skips the generic keyword handlers
export async function respondToReplyPhrase(message: Message): Promise<boolean> {
	if (!message.reference?.messageId) return false;
	const phrase = strip(message.content.toLowerCase());
	const responder = responders.find((r) => phrase.includes(r.match));
	if (!responder) return false;
	if ((permsOf(message.author.id) & responder.allow) === 0) return false;

	const referenced = await message.fetchReference().catch(() => null);
	if (!referenced) return false;
	return responder.respond(message, referenced);
}
