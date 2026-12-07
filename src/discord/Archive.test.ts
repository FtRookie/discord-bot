import { describe, expect, test } from "bun:test";
import { forget, missing, remember, revise, type Snapshot, WINDOW, window } from "@/discord/Archive.ts";

let next = 1000n;
const snap = (channelId: string, content = "hi"): Snapshot => ({
	id: (next++).toString(),
	channelId,
	authorId: "u",
	authorTag: "u",
	content,
	attachments: [],
	createdTimestamp: 0,
});

describe("archive window", () => {
	test("keeps only the newest WINDOW messages per channel", () => {
		const all = Array.from({ length: WINDOW + 5 }, () => snap("a"));
		for (const s of all) remember(s);
		remember(snap("b"));
		expect(window("a").map((s) => s.id)).toEqual(all.slice(5).map((s) => s.id));
		expect(window("b")).toHaveLength(1);
	});

	test("revise and forget", () => {
		const s = snap("c", "before");
		remember(s);
		revise({ ...s, content: "after" });
		expect(forget("c", s.id)?.content).toBe("after");
		expect(forget("c", s.id)).toBeUndefined();
	});

	test("missing is what a fetch didn't return, up to the newest it could have covered", () => {
		const [a, b, c, d] = [snap("d"), snap("d"), snap("d"), snap("d")];
		for (const s of [a, b, c, d]) remember(s);
		expect(missing("d", new Set([a.id, c.id, d.id])).map((s) => s.id)).toEqual([b.id]);
		// a full page that ended at c says nothing about d
		expect(missing("d", new Set([a.id, c.id]), c.id).map((s) => s.id)).toEqual([b.id]);
	});

	test("snowflakes compare numerically across lengths", () => {
		const short = { ...snap("e"), id: "999" };
		const long = { ...snap("e"), id: "1000" };
		remember(short);
		remember(long);
		expect(missing("e", new Set(), "999").map((s) => s.id)).toEqual(["999"]);
	});
});
