import { describe, expect, test } from "bun:test";
import { blockList } from "@/command/commands/moderation/Builds.ts";
import type { SaveBlock } from "@/game/builds/BuildsUpload.ts";

const blocks = (id: string, n: number): SaveBlock[] =>
	Array.from({ length: n }, () => ({ id, loc: [0, 0, 0, [0, 0, 0]] }));

describe("/builds block list", () => {
	test("one kind a line, most used first, counts aligned", () => {
		const embed = blockList({ ownerId: 1, origin: [], blocks: [...blocks("wedge", 3), ...blocks("block", 12)] });
		expect(embed.data.title).toBe("15 blocks · 2 kinds");
		expect(embed.data.description).toBe("```\n12  block\n 3  wedge\n```");
	});

	test("past the embed's cap, the rest is counted", () => {
		const many = Array.from({ length: 500 }, (_, i) => blocks(`block${i}`, 1)).flat();
		const text = blockList({ ownerId: 1, origin: [], blocks: many }).data.description ?? "";
		expect(text.length).toBeLessThanOrEqual(4096);
		expect(text).toMatch(/\n\+\d+ more\n```$/);
	});
});
