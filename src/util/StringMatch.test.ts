import { expect, test } from "bun:test";
import { countMatches, Match, MatchPreset, matches } from "@/util/StringMatch.ts";

test("a wildcard term a|b matches either word, and only as a whole word", () => {
	const { wildcard } = MatchPreset;
	expect(matches("how do I use it", "use|get", wildcard).hits).toBe(1);
	expect(matches("where do I get it", "use|get", wildcard).hits).toBe(1);
	expect(matches("use it, then get it", "use|get", wildcard).hits).toBe(2);
	expect(matches("useful getter", "use|get", wildcard).hits).toBe(0);
	expect(matches("literally use|get", "use|get", wildcard).hits).toBe(2);
});

test("alternatives count as one term towards a rule's count", () => {
	const terms = ["use|get", "lua"];
	expect(countMatches("how do I get lua", terms, MatchPreset.wildcard)).toBe(2);
	expect(countMatches("how do I get it", terms, MatchPreset.wildcard)).toBe(1);
});

test("a prefix term a|b matches a word starting with either", () => {
	expect(matches("getting there", "use|get", MatchPreset.prefix).hits).toBe(1);
	expect(matches("forget it", "use|get", MatchPreset.prefix).hits).toBe(0);
});

test("the indices still address the original message", () => {
	const { indices, lengths } = matches("so, GET it", "use|get", MatchPreset.wildcard);
	expect(indices).toEqual([4]);
	expect(lengths).toEqual([3]);
});

test("with leet folding the bar still splits alternatives", () => {
	expect(matches("sh!t", "shit|crap", Match.Normalized | Match.Leet | Match.Wildcard).hits).toBe(1);
	expect(matches("crap", "shit|crap", Match.Normalized | Match.Leet | Match.Wildcard).hits).toBe(1);
});

test("empty alternatives are ignored, and a bare bar matches nothing", () => {
	expect(matches("get it", "|get|", MatchPreset.wildcard).hits).toBe(1);
	expect(matches("get it", "|", MatchPreset.wildcard).hits).toBe(0);
});
