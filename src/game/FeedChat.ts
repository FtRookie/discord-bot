import type { Message } from "discord.js";
import { can, Perms } from "@/discord/Permissions.ts";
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
		if (!text) throw new UserError("Nothing to say: write the message after @chat.");
		if (text.length > 200) throw new UserError("Keep it to 200 characters, Roblox chat's limit.");
		const hit = screen(text);
		if (hit) throw blockedWord(hit, "your message");
		const name = message.member?.displayName ?? message.author.displayName;
		const nameHit = screen(name);
		if (nameHit) throw blockedWord(nameHit, "your display name");

		const verdict = targetedVerdict(await publishAndCollect(createCommand("say", { name, text }, post.jobId)));
		// a server without say answers Unsupported; one from before say dropped its filter fails on it or on userId
		if (verdict.kind === "unconfirmed" || (verdict.kind === "acted" && verdict.outcome === "Fail")) {
			await announceInstead(message, post.jobId, `[${name}]: ${text}`);
			return;
		}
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

// shown in that server's chat as a server announcement, `[SERVER]: [name]: text`, and not replayed to late joiners
async function announceInstead(message: Message, jobId: string, line: string): Promise<void> {
	const verdict = targetedVerdict(
		await publishAndCollect(createCommand("announce", { text: line, display: "chat", ttl: 0 }, jobId)),
	);
	if (verdict.kind !== "acted") throw new UserError("The server didn't answer; it may have shut down.");
	if (verdict.outcome !== "Success") throw new UserError(`Not shown: ${verdict.ack.response ?? "unknown error"}.`);
	await message.react("✅");
	await reply(message, "-# This server's game version can't @chat, so it went out as an announcement instead.");
}

const reply = (message: Message, content: string) =>
	message.reply({ content, allowedMentions: { parse: [] } }).catch(() => {});
