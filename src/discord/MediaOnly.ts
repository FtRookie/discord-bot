import type { Message } from "discord.js";
import { Config } from "@/Config.ts";

const NOTICE = "Post text in a thread, the channel is reserved for images and videos";
const NOTICE_MS = 10_000; // the notice is removed too, so the channel stays media

/** True when a file is an image or a video */
export const isMedia = (contentType: string | null | undefined) => /^(image|video)\//.test(contentType ?? "");

/** A message in the media-only channel with no media attached, which gets deleted */
export function breaksMediaOnly(message: Message): boolean {
	if (message.channelId !== Config.discord.mediaOnlyChannelId || message.author.bot) return false;
	return !message.attachments.some((a) => isMedia(a.contentType));
}

export async function enforceMediaOnly(message: Message): Promise<void> {
	if (!breaksMediaOnly(message)) return;
	const notice = await message
		.reply({ content: NOTICE, allowedMentions: { parse: [], repliedUser: true } })
		.catch(() => null);
	await message.delete().catch((err: unknown) => console.error("[media-only] could not delete a message:", err));
	if (notice) setTimeout(() => notice.delete().catch(() => {}), NOTICE_MS);
}
