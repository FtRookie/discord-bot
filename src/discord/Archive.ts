import type { Message } from "discord.js";

/** What the log needs from a message, kept after Discord has forgotten it. */
export type Snapshot = {
	id: string;
	channelId: string;
	authorId: string;
	authorTag: string;
	content: string;
	attachments: string[];
	createdTimestamp: number;
};

export const WINDOW = 30; // messages kept per channel

// channel ID → newest messages, oldest first; in memory only, so a restart empties them
const windows = new Map<string, Snapshot[]>();

export function snap(message: Message): Snapshot {
	return {
		id: message.id,
		channelId: message.channelId,
		authorId: message.author.id,
		authorTag: message.author.tag,
		content: message.content,
		attachments: message.attachments.map((a) => a.name),
		createdTimestamp: message.createdTimestamp,
	};
}

export function remember(snapshot: Snapshot): void {
	const window = windows.get(snapshot.channelId) ?? [];
	window.push(snapshot);
	if (window.length > WINDOW) window.shift();
	windows.set(snapshot.channelId, window);
}

/** Updates an archived message after an edit, so a later delete shows what it last said. */
export function revise(snapshot: Snapshot): void {
	const window = windows.get(snapshot.channelId);
	const index = window?.findIndex((s) => s.id === snapshot.id) ?? -1;
	if (window && index !== -1) window[index] = snapshot;
}

export function forget(channelId: string, id: string): Snapshot | undefined {
	const window = windows.get(channelId);
	const index = window?.findIndex((s) => s.id === id) ?? -1;
	if (!window || index === -1) return undefined;
	return window.splice(index, 1)[0];
}

export function channels(): Iterable<string> {
	return windows.keys();
}

export function window(channelId: string): readonly Snapshot[] {
	return windows.get(channelId) ?? [];
}

/** Archived messages not in `present`; any newer than `newestChecked` (the fetch's reach) are unknown, so left out. */
export function missing(channelId: string, present: ReadonlySet<string>, newestChecked?: string): Snapshot[] {
	const limit = newestChecked === undefined ? undefined : BigInt(newestChecked);
	return window(channelId).filter((s) => !present.has(s.id) && (limit === undefined || BigInt(s.id) <= limit));
}
