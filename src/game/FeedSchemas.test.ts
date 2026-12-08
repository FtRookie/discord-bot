import { describe, expect, test } from "bun:test";
import { checkPayload, schemaTopics } from "@/game/FeedSchemas.ts";
import { FEED_TOPICS } from "@/game/KafkaFeeds.ts";

describe("kafka feed schemas", () => {
	test("every topic a channel can subscribe to has a schema", () => {
		expect<string[]>([...FEED_TOPICS].sort()).toEqual(schemaTopics().sort());
	});

	test("a matching payload passes, with fields the schema doesn't name dropped, nested too", () => {
		expect(
			checkPayload("game.join_leave", {
				userId: 1,
				joined: false,
				newField: "x",
				session: { minutes: 5, alsoNew: 1 },
			}),
		).toEqual({ ok: true, data: { userId: 1, joined: false, session: { minutes: 5 } } });
	});

	test("a missing field, a changed type or a new enum value is a mismatch", () => {
		expect(checkPayload("game.chat", { channel: "RBXGeneral" }).ok).toBe(false);
		expect(checkPayload("game.chat", { userId: "1", channel: "RBXGeneral" }).ok).toBe(false);
		const changed = checkPayload("game.player_ban", { userId: 1, source: "webhook" });
		expect(changed.ok).toBe(false);
		if (!changed.ok) expect(changed.reason).toStartWith("/source");
	});
});
