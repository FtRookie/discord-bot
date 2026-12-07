import type { Client } from "discord.js";
import { Config, env } from "@/Config.ts";
import { LogColor, logEvent } from "@/discord/Log.ts";
import { richTextToMarkdown } from "@/util/RichText.ts";

// a new entry is posted only while armed by a publish; edits to a posted entry go through any time
let armedUntil = 0;
let armedPublishAt = 0;

let syncing = false;
let lastSynced: string | undefined;
let lastHoldLog: string | undefined;

export function armChangelog(announce: boolean, publishedAt: number) {
	armedUntil = announce ? Date.now() + Config.github.armWindowMs : 0;
	armedPublishAt = publishedAt;
	lastSynced = undefined;
}

export async function syncChangelog(client: Client) {
	if (syncing) return;
	syncing = true;
	try {
		const latest = await fetchLatestAnnouncement();
		if (!latest) return;
		const { message, date } = latest;

		const armed = Date.now() < armedUntil;
		if (message === lastSynced && !armed) return;

		const { testMode, pingRoleId } = Config.discord;
		const channelId = testMode ? Config.discord.testChannelId : Config.discord.channelId;
		// an allow-list, so stray mentions in changelog text never ping
		const allowedMentions = testMode ? { parse: [] } : { roles: [pingRoleId] };

		const channel = await client.channels.fetch(channelId);
		if (!channel?.isSendable()) throw new Error(`Channel ${channelId} is not sendable`);

		const heading = message.split("\n")[0];
		const recent = await channel.messages.fetch({ limit: 50 });
		const existing = recent.find((m) => m.author.id === m.client.user.id && m.content.split("\n")[0] === heading);

		if (existing) {
			armedUntil = 0; // this entry already announced the publish
			if (existing.content !== message) {
				await withTimeout(existing.edit({ content: message, allowedMentions }), 30_000, "edit");
				console.log(`[changelog] edited: ${heading}`);
				void logEvent(
					"Update announcement edited",
					LogColor.System,
					[`In <#${channelId}>`],
					heading ?? message,
				);
			}
			lastSynced = message;
			return;
		}

		const hold = (reason: string) => {
			if (lastHoldLog !== `${heading}|${reason}`) {
				console.log(`[changelog] ${heading} ${reason}`);
				lastHoldLog = `${heading}|${reason}`;
			}
			lastSynced = message;
		};
		if (!armed) return hold("is waiting for a game publish");
		if (!matchesPublishDay(date, armedPublishAt)) {
			return hold(`is dated ${date}, which doesn't match the publish day — holding`);
		}

		await withTimeout(channel.send({ content: message, allowedMentions }) as Promise<unknown>, 30_000, "send");
		armedUntil = 0; // closed only once the send has succeeded
		lastSynced = message;
		console.log(`[changelog] announced: ${heading}`);
		void logEvent("Update announced", LogColor.System, [`In <#${channelId}>`], heading ?? message);
	} finally {
		syncing = false;
	}
}

let etag: string | undefined;

let cached: { message: string; date: string } | undefined;

async function fetchLatestAnnouncement(): Promise<{ message: string; date: string } | undefined> {
	const { owner, repo, filePath } = Config.github;
	const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`, {
		headers: {
			Authorization: `Bearer ${env("GITHUB_TOKEN")}`,
			Accept: "application/vnd.github.raw+json",
			...(etag ? { "If-None-Match": etag } : {}),
		},
		signal: AbortSignal.timeout(20_000), // a hung request would hold the syncing guard and stop every later poll
	});
	if (res.status === 304) return cached;
	if (!res.ok) throw new Error(`GitHub API responded ${res.status}`);

	etag = res.headers.get("etag") ?? undefined;
	const entry = parseLatestEntry(await res.text());
	if (!entry) {
		console.warn("[changelog] no entry parsed — has the UpdateLogs.ts format changed?");
		cached = undefined;
		return undefined;
	}
	cached = { message: formatUpdateMessage(entry, Config.discord.pingRoleId), date: entry.date };
	return cached;
}

// within a day of either end of the entry's date, so any timezone pairing works
function matchesPublishDay(entryDate: string, publishAt: number): boolean {
	const day = Date.parse(`${entryDate}T00:00:00Z`);
	if (Number.isNaN(day) || publishAt === 0) return false;
	return publishAt >= day - 24 * 3_600_000 && publishAt < day + 48 * 3_600_000;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
	promise.catch(() => {}); // the race may settle first, leaving this rejection unhandled
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s — will retry`)), ms);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

type UpdateEntry = { header: string; date: string; lines: string[] };

/** The first (newest) entry of UpdateLogs.ts; null if it is malformed, never an older one. */
export function parseLatestEntry(source: string): UpdateEntry | null {
	// commented-out entries are unreleased
	const code = source
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.split("\n")
		.filter((line) => !line.trim().startsWith("//"))
		.join("\n");

	const headerPattern = /Header:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/;
	const first = code.match(headerPattern);
	if (!first || first.index === undefined) return null;
	const rest = code.slice(first.index + first[0].length);
	const next = rest.search(/\bHeader:/);
	const entry = next === -1 ? rest : rest.slice(0, next);

	const dateMatch = entry.match(/\bDate:\s*"(\d{4}-\d{2}-\d{2})"/);
	const contentMatch = entry.match(/\bContent:\s*`([^`]*)`/);
	if (!dateMatch || !contentMatch) return null;

	const header = richTextToMarkdown((first[1] ?? first[2] ?? "").replace(/\\(.)/g, "$1")).trim();
	const date = dateMatch[1] ?? "";
	// converted before splitting, so a <br/> becomes its own quoted line
	const lines = richTextToMarkdown(contentMatch[1] ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	if (!header || !date || lines.length === 0) return null;

	return { header, date, lines };
}

function formatUpdateMessage(entry: UpdateEntry, pingRoleId: string): string {
	const title = entry.header.slice(0, 200);
	const quoted = entry.lines.map((line) => `> ${line}`);
	const wrap = (bullets: string[]) =>
		[`# Update ${entry.date} "${title}"`, ...bullets, "", `|| <@&${pingRoleId}> ||`].join("\n");

	let kept = quoted.length;
	let message = wrap(quoted);
	// Discord's message limit
	while (message.length > 2000 && kept > 0) {
		kept--;
		message = wrap([...quoted.slice(0, kept), "> …"]);
	}
	return message;
}
