import { describe, expect, test } from "bun:test";
import { feedEmbed } from "@/game/KafkaFeeds.ts";

describe("kafka feed embeds", () => {
	test("the payload as indented JSON, the server in the footer", () => {
		const embed = feedEmbed({
			eventId: "e1",
			topic: "game.player_report",
			at: 1_700_000_000_000,
			server: { jobId: "job-1", placeVersion: 42 },
			data: { reporterId: 1, reason: "griefing" },
		}).data;
		expect(embed.title).toBe("game.player_report");
		expect(embed.description).toBe('```json\n{\n  "reporterId": 1,\n  "reason": "griefing"\n}\n```');
		expect(embed.footer?.text).toBe("job-1 · v42");
	});

	test("a ``` in the payload can't close the block, and a long one is cut inside it", () => {
		const embed = feedEmbed({ eventId: "e2", topic: "game.chat", at: 0, data: { text: "```".repeat(2000) } }).data;
		const description = embed.description ?? "";
		expect(description.length).toBeLessThanOrEqual(4096);
		expect(description.slice(7, -4)).not.toContain("```");
		expect(description.endsWith("…\n```")).toBe(true);
	});
});
