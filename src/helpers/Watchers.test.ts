import { describe, expect, test } from "bun:test";
import { Config } from "../Config.ts";
import { defaultRestartText, PollActs, PublishFromKafka, parseLatestEntry, SkipPublishEvent } from "./Watchers.ts";

describe("the game.publish event and the Roblox poll act once per publish", () => {
	const minute = 60_000;
	const now = 100 * minute;
	const match = Config.publish.matchMs;

	test("the poll stands down for an event that arrived before or during its grace period", () => {
		expect(PollActs(now, now - 40_000)).toBe(false); // the script's event usually lands before the poll sees it
		expect(PollActs(now, now + Config.publish.graceMs - 1)).toBe(false);
	});

	test("the poll falls back when no event came, or only one for an earlier publish", () => {
		expect(PollActs(now, 0)).toBe(true);
		expect(PollActs(now, now - match - 1)).toBe(true);
	});

	test("an event the poll already fell back for is ignored, even when read back late", () => {
		expect(SkipPublishEvent(now, now - 2 * minute, now - minute)).toBe("the poll already acted on it");
	});

	test("an event is acted on when fresh and the poll has not acted", () => {
		expect(SkipPublishEvent(now, now - 1000, 0)).toBeUndefined();
		expect(SkipPublishEvent(now, now - 1000, now - match - 1)).toBeUndefined();
	});

	test("an event older than the match window is a read-back of something long handled", () => {
		expect(SkipPublishEvent(now, now - match - 1, 0)).toBe("too old");
	});
});

describe("a game.publish event", () => {
	const envelope = (data: unknown) => ({ eventId: "e", topic: "game.publish", at: 0, data });

	test("announces and restarts with the usual warning unless it says otherwise", () => {
		expect(PublishFromKafka(envelope({ version: 876, placeId: 1 }))).toEqual({
			version: 876,
			placeId: 1,
			flags: { announce: true, restart: true },
			restartText: defaultRestartText,
		});
	});

	test("carries the restart warning the publish script was given, and falls back on a blank one", () => {
		expect(PublishFromKafka(envelope({ version: 876, placeId: 1, restartText: "Hotfix!" }))?.restartText).toBe(
			"Hotfix!",
		);
		expect(PublishFromKafka(envelope({ version: 876, placeId: 1, restartText: "  " }))?.restartText).toBe(
			defaultRestartText,
		);
		expect(PublishFromKafka(envelope({ version: 876, placeId: 1, restartText: 5 }))?.restartText).toBe(
			defaultRestartText,
		);
	});

	test("carries the flags the publish script was given", () => {
		expect(
			PublishFromKafka(envelope({ version: 876, placeId: 1, announce: false, restart: false }))?.flags,
		).toEqual({
			announce: false,
			restart: false,
		});
	});

	test("without a version or place id is not a publish", () => {
		expect(PublishFromKafka(envelope({ placeId: 1 }))).toBeUndefined();
		expect(PublishFromKafka(envelope({ version: "876", placeId: 1 }))).toBeUndefined();
		expect(PublishFromKafka(envelope(null))).toBeUndefined();
	});
});

const entry = (fields: string) => `\t{\n${fields}\n\t},\n`;
const file = (...entries: string[]) => `export const UpdateLogs = [\n${entries.join("")}];\n`;

describe("the newest update log entry", () => {
	test("is read whatever fields sit between Date and Content", () => {
		const source = file(
			entry(
				`\t\tHeader: "Sharing Is Caring",\n\t\tDate: "2026-12-01",\n\t\tIcon: "91270053911856",\n\t\tEffect: "Halo",\n\t\tContent: \`\n\t\t\tExport a build\n\t\t\`,`,
			),
			entry(`\t\tHeader: "Blast Radius",\n\t\tDate: "2026-11-26",\n\t\tContent: \`\n\t\t\tOld news\n\t\t\`,`),
		);
		expect(parseLatestEntry(source)).toEqual({
			header: "Sharing Is Caring",
			date: "2026-12-01",
			lines: ["Export a build"],
		});
	});

	test("skips a commented-out entry above it", () => {
		const source = file(
			`\t// {\n\t// \tHeader: "Unreleased",\n\t// \tDate: "2027-01-01",\n\t// \tContent: \`\n\t// \t\tSoon\n\t// \t\`,\n\t// },\n`,
			entry(`\t\tHeader: "Released",\n\t\tDate: "2026-12-01",\n\t\tContent: \`\n\t\t\tNow\n\t\t\`,`),
		);
		expect(parseLatestEntry(source)?.header).toBe("Released");
	});

	test("a malformed newest entry is not replaced by an older one", () => {
		const source = file(
			entry(`\t\tHeader: "Broken",\n\t\tContent: \`\n\t\t\tNo date\n\t\t\`,`),
			entry(`\t\tHeader: "Blast Radius",\n\t\tDate: "2026-11-26",\n\t\tContent: \`\n\t\t\tOld news\n\t\t\`,`),
		);
		expect(parseLatestEntry(source)).toBeNull();
	});
});
