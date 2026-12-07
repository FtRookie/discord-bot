import { describe, expect, test } from "bun:test";
import { Config } from "@/Config.ts";
import { pollActs, publishFromKafka, skipPublishEvent } from "@/game/Publish.ts";
import { defaultRestartText } from "@/game/Restart.ts";

describe("the game.publish event and the Roblox poll act once per publish", () => {
	const minute = 60_000;
	const now = 100 * minute;
	const match = Config.publish.matchMs;

	test("the poll stands down for an event that arrived before or during its grace period", () => {
		expect(pollActs(now, now - 40_000)).toBe(false); // the script's event usually lands before the poll sees it
		expect(pollActs(now, now + Config.publish.graceMs - 1)).toBe(false);
	});

	test("the poll falls back when no event came, or only one for an earlier publish", () => {
		expect(pollActs(now, 0)).toBe(true);
		expect(pollActs(now, now - match - 1)).toBe(true);
	});

	test("an event the poll already fell back for is ignored, even when read back late", () => {
		expect(skipPublishEvent(now, now - 2 * minute, now - minute)).toBe("the poll already acted on it");
	});

	test("an event is acted on when fresh and the poll has not acted", () => {
		expect(skipPublishEvent(now, now - 1000, 0)).toBeUndefined();
		expect(skipPublishEvent(now, now - 1000, now - match - 1)).toBeUndefined();
	});

	test("an event older than the match window is a read-back of something long handled", () => {
		expect(skipPublishEvent(now, now - match - 1, 0)).toBe("too old");
	});
});

describe("a game.publish event", () => {
	const envelope = (data: unknown) => ({ eventId: "e", topic: "game.publish", at: 0, data });

	test("announces and restarts with the usual warning unless it says otherwise", () => {
		expect(publishFromKafka(envelope({ version: 876, placeId: 1 }))).toEqual({
			version: 876,
			placeId: 1,
			flags: { announce: true, restart: true },
			restartText: defaultRestartText,
		});
	});

	test("carries the restart warning the publish script was given, and falls back on a blank one", () => {
		expect(publishFromKafka(envelope({ version: 876, placeId: 1, restartText: "Hotfix!" }))?.restartText).toBe(
			"Hotfix!",
		);
		expect(publishFromKafka(envelope({ version: 876, placeId: 1, restartText: "  " }))?.restartText).toBe(
			defaultRestartText,
		);
		expect(publishFromKafka(envelope({ version: 876, placeId: 1, restartText: 5 }))?.restartText).toBe(
			defaultRestartText,
		);
	});

	test("carries the flags the publish script was given", () => {
		expect(
			publishFromKafka(envelope({ version: 876, placeId: 1, announce: false, restart: false }))?.flags,
		).toEqual({
			announce: false,
			restart: false,
		});
	});

	test("without a version or place id is not a publish", () => {
		expect(publishFromKafka(envelope({ placeId: 1 }))).toBeUndefined();
		expect(publishFromKafka(envelope({ version: "876", placeId: 1 }))).toBeUndefined();
		expect(publishFromKafka(envelope(null))).toBeUndefined();
	});
});
