import type { Message } from "discord.js";
import { deleteUnlogged } from "@/discord/MessageLog.ts";
import { verifyWithCode } from "@/game/LinkRewards.ts";
import { UserError } from "@/util/Errors.ts";

// the whole message, as the game shows the command to type: "/verify XXXX-XXXX" or the slash form "/verify code:XXXX-XXXX",
// in the game's LINK_CODE_ALPHABET (KafkaController.ts), which has no vowels, 0 or 1
const ATTEMPT = /^\/verify (?:code:)?([B-DF-HJ-NP-TV-XZ2-9]{4}-[B-DF-HJ-NP-TV-XZ2-9]{4})$/;
const REPLY_MS = 20_000; // a reply in the channel is seen by everyone, so it goes once read

/** The code a message tries to /verify with, when the message is exactly that command pasted into chat */
export const verifyAttempt = (content: string): string | undefined => content.trim().match(ATTEMPT)?.[1];

/** A /verify pasted into chat: the message goes, unlogged, before anyone else can redeem its code, and is acted on */
export async function verifyFromChat(message: Message): Promise<void> {
	if (message.author.bot || !message.inGuild()) return;
	const code = verifyAttempt(message.content);
	if (!code) return;
	await deleteUnlogged(message);

	let content: string;
	try {
		content = await verifyWithCode(message.guild, message.author.id, code);
	} catch (err) {
		if (!(err instanceof UserError)) console.error("[verify] verifying from chat failed:", err);
		content = err instanceof UserError ? err.message : "Something went wrong — try /verify again.";
	}
	const reply = await message.channel
		.send({ content: `<@${message.author.id}> ${content}`, allowedMentions: { users: [message.author.id] } })
		.catch(() => undefined);
	if (reply) setTimeout(() => void reply.delete().catch(() => {}), REPLY_MS);
}
