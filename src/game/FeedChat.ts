import type { Message } from "discord.js";
import { can, Perms } from "@/discord/Permissions.ts";
import { linksByDiscord } from "@/game/AccountLinks.ts";
import { targetedVerdict } from "@/game/Acks.ts";
import { postByThread } from "@/game/FeedForums.ts";
import { createCommand, publishAndCollect } from "@/game/GameCommands.ts";
import { UserError } from "@/util/Errors.ts";
import { blockedWord, screen } from "@/util/Filter.ts";

const PREFIX = /^@chat\s+/i;

/** `@chat text` in a server's feed post says it in that server's chat as `[name]: text`; staff who can announce only */
export async function relayChat(message: Message): Promise<void> {
	if (message.author.bot || !message.channel.isThread()) return;
	const prefix = message.content.match(PREFIX);
	if (!prefix) return;
	const post = postByThread(message.channelId);
	if (!post?.jobId) return;

	try {
		if (!can(message.author.id, Perms.Announce)) throw new UserError("Only staff who can /announce can use @chat.");
		if (post.closed) throw new UserError("That server has shut down.");
		const text = message.content.slice(prefix[0].length).trim();
		if (text.length > 200) throw new UserError("Keep it to 200 characters, Roblox chat's limit.");
		const hit = screen(text);
		if (hit) throw blockedWord(hit, "your message");
		// the game filters it as chat written by this Roblox account, so one has to be linked
		const link = linksByDiscord(message.author.id)[0];
		if (!link) throw new UserError("Link your Roblox account with /verify first: the game's chat filter needs it.");

		const name = message.member?.displayName ?? message.author.displayName;
		const acks = await publishAndCollect(createCommand("say", { name, text, userId: link.robloxId }, post.jobId));
		const verdict = targetedVerdict(acks);
		if (verdict.kind === "unconfirmed")
			throw new UserError("Not confirmed: that server is likely on a game version from before @chat.");
		if (verdict.kind !== "acted") throw new UserError("The server didn't answer; it may have shut down.");
		if (verdict.outcome !== "Success")
			throw new UserError(`Not shown: ${verdict.ack.response ?? "unknown error"}.`);

		await message.react("✅");
		const shown = verdict.ack.response;
		if (shown && shown !== `[${name}]: ${text}`) await reply(message, `-# Shown in game as: ${shown}`);
	} catch (err) {
		if (!(err instanceof UserError)) console.error("[feed chat] relaying failed:", err);
		await message.react("❌").catch(() => {});
		await reply(message, err instanceof UserError ? err.message : "Couldn't send that to the server.");
	}
}

const reply = (message: Message, content: string) =>
	message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
