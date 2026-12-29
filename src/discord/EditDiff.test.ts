import { describe, expect, test } from "bun:test";
import { diffWords, renderDiff } from "@/discord/EditDiff.ts";

describe("diffWords", () => {
	test("marks the changed word only", () => {
		expect(diffWords("the quick fox", "the slow fox")).toEqual([
			{ kind: "=", text: "the " },
			{ kind: "-", text: "quick" },
			{ kind: "+", text: "slow" },
			{ kind: "=", text: " fox" },
		]);
	});
});

describe("renderDiff", () => {
	test("a short edit shows the whole line on each side", () => {
		expect(renderDiff("the quick fox", "the slow fox", 1000)).toBe("```diff\n- the quick fox\n+ the slow fox\n```");
	});

	test("an addition alone has only a + line", () => {
		expect(renderDiff("hello", "hello there", 1000)).toBe("```diff\n+ hello there\n```");
	});

	test("long unchanged text is cut to context around each change", () => {
		const words = Array.from({ length: 60 }, (_, i) => `w${i}`);
		const before = words.join(" ");
		const after = words.map((w) => (w === "w5" ? "FIVE" : w === "w50" ? "FIFTY" : w)).join(" ");
		const diff = renderDiff(before, after, 1000) ?? "";
		const lines = diff.split("\n").slice(1, -1);
		expect(lines).toHaveLength(4);
		expect(lines[0]).toStartWith("- w0 w1");
		expect(lines[0]).toContain("w5");
		expect(lines[0]).toEndWith("…");
		expect(lines[1]).toContain("FIVE");
		expect(lines[2]).toStartWith("- …");
		expect(lines[2]).toContain("w50");
		expect(lines[3]).toContain("FIFTY");
		expect(diff).not.toContain("w25");
	});

	test("newlines and backticks can't break the block", () => {
		const diff = renderDiff("a\nb", "a\n```b```", 1000) ?? "";
		expect(diff.split("\n")).toHaveLength(4);
		expect(diff.slice(3, -3)).not.toContain("```");
	});

	test("no text change gives nothing", () => {
		expect(renderDiff("same", "same", 1000)).toBeUndefined();
	});

	test("stays within the limit", () => {
		const diff = renderDiff("a ".repeat(3000), "b ".repeat(3000), 500) ?? "";
		expect(diff.length).toBeLessThanOrEqual(500);
		expect(diff).toEndWith("```");
	});
});
