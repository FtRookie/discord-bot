import type { Client } from "discord.js";
import { Config, env } from "@/Config.ts";
import { armChangelog, syncChangelog } from "@/discord/Changelog.ts";
import { LogColor, logEvent, when } from "@/discord/Log.ts";
import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";
import { announceAndRestart, defaultRestartText, resumePendingRestart } from "@/game/Restart.ts";

let lastPlaceUpdate: number | undefined;

export type PublishFlags = { announce: boolean; restart: boolean };
const defaultFlags: PublishFlags = { announce: true, restart: true };

export type PublishEvent = { version: number; placeId: number; flags: PublishFlags; restartText: string };

// game.publish message from npm run publish
export function publishFromKafka(envelope: KafkaEnvelope): PublishEvent | undefined {
	const data = envelope.data as {
		version?: unknown;
		placeId?: unknown;
		announce?: unknown;
		restart?: unknown;
		restartText?: unknown;
	} | null;
	if (typeof data?.version !== "number" || typeof data.placeId !== "number") return undefined;
	return {
		version: data.version,
		placeId: data.placeId,
		flags: { announce: data.announce !== false, restart: data.restart !== false },
		restartText:
			typeof data.restartText === "string" && data.restartText.trim() !== ""
				? data.restartText
				: defaultRestartText,
	};
}

// Date.now() when each path last acted on a publish. Within Config.publish.matchMs of each other they are the same
// publish: the poll defers to an event, and an event arriving after the poll fell back is not acted on twice
let kafkaPublishAt = 0;
let pollPublishAt = 0;
const seenPublishEvents: string[] = [];

// reason to skip, or undefined to act
export function skipPublishEvent(now: number, eventAt: number, pollActedAt: number): string | undefined {
	// a read-back after a reconnect can carry a publish long since handled
	if (now - eventAt > Config.publish.matchMs) return "too old";
	if (now - pollActedAt <= Config.publish.matchMs) return "the poll already acted on it";
	return undefined;
}

export function pollActs(detectedAt: number, eventActedAt: number): boolean {
	return Math.abs(eventActedAt - detectedAt) > Config.publish.matchMs;
}

export function startWatchers(client: Client) {
	const every = (name: string, fn: () => Promise<void>) => {
		const run = async () => {
			try {
				await fn();
			} catch (err) {
				console.error(`[${name}] poll failed:`, err);
			}
		};
		void run();
		setInterval(run, Config.publish.pollMs);
	};

	every("publish", () => checkGamePublish(client));
	every("changelog", () => syncChangelog(client));

	// npm run publish reports each deploy with its flags, so it is acted on at once and as asked; the poll above
	// stays for publishes that skip the script, such as File > Publish in Studio
	kafkaSubscribe(["game.publish"], (envelope) => {
		const publish = publishFromKafka(envelope);
		if (!publish || seenPublishEvents.includes(envelope.eventId)) return;
		seenPublishEvents.push(envelope.eventId);
		if (seenPublishEvents.length > 50) seenPublishEvents.shift();

		if (String(publish.placeId) !== Config.roblox.placeId) return;
		const skip = skipPublishEvent(Date.now(), envelope.at, pollPublishAt);
		if (skip) {
			console.log(`[publish] version ${publish.version} from game.publish ignored: ${skip}`);
			return;
		}

		kafkaPublishAt = Date.now();
		onPublish(
			client,
			envelope.at,
			publish.flags,
			`npm run publish, version ${publish.version}`,
			publish.restartText,
		);
	});

	void resumePendingRestart();
}

function onPublish(
	client: Client,
	publishedAt: number,
	flags: PublishFlags,
	source: string,
	restartText = defaultRestartText,
) {
	// no announcement also closes a window a previous publish left open, so nothing is posted on the back of this one
	armChangelog(flags.announce, publishedAt);
	console.log(
		`[publish] ${source} — announcements ${flags.announce ? "armed" : "skipped"}, ` +
			`restart ${flags.restart ? "scheduled" : "skipped"}`,
	);
	void logEvent("Game update detected", LogColor.System, [
		`Published ${when(publishedAt)}, from ${source}.`,
		flags.restart ? "Outdated servers get a warning, then a restart." : "No restart: the publish asked for none.",
		...(flags.announce ? [] : ["No changelog announcement: the publish asked for none."]),
	]);
	if (flags.restart) void announceAndRestart(restartText); // any publish rolls out to outdated servers, changelog entry or not
	syncChangelog(client).catch((err) => console.error("[changelog] sync after publish failed:", err));
}

async function checkGamePublish(client: Client) {
	const { universeId, placeId } = Config.roblox;
	const res = await fetch(`https://apis.roblox.com/cloud/v2/universes/${universeId}/places/${placeId}`, {
		headers: { "x-api-key": env("ROBLOX_API_KEY") },
		signal: AbortSignal.timeout(20_000),
	});
	if (!res.ok) throw new Error(`Roblox API responded ${res.status}`);

	const place = (await res.json()) as { updateTime?: string };
	const updatedAt = Date.parse(place.updateTime ?? "");
	if (Number.isNaN(updatedAt)) return;

	// first poll after boot only seeds, so a restart never re-announces
	const published = lastPlaceUpdate !== undefined && updatedAt !== lastPlaceUpdate;
	lastPlaceUpdate = updatedAt;
	if (!published) return;

	// the script reports right after its upload, so its event usually lands first; the wait covers it landing after
	const detectedAt = Date.now();
	console.log(`[publish] place updated ${place.updateTime} — waiting for its game.publish event`);
	setTimeout(() => {
		if (!pollActs(detectedAt, kafkaPublishAt)) return;
		// no event: a Studio publish, or the script's report failed or never reached the bot. Its flags are unknown
		pollPublishAt = Date.now();
		onPublish(client, updatedAt, defaultFlags, "the Roblox poll, no game.publish event arrived");
	}, Config.publish.graceMs);
}
