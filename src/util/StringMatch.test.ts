import { expect, test } from "bun:test";
import { countMatches, Match, MatchPreset, matches, splitWordTerms } from "@/util/StringMatch.ts";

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

test("brackets keep a phrase together as one word or alternative", () => {
	expect(splitWordTerms("how get|use verify|lua|(to verify)")).toEqual(["how", "get|use", "verify|lua|to verify"]);
	expect(splitWordTerms("(how  do I)  lua")).toEqual(["how do I", "lua"]);
	expect(splitWordTerms("a (b")).toBeUndefined();
	expect(splitWordTerms("a) b")).toBeUndefined();
});

test("a rule with a phrase alternative fires on the phrase, not its words apart", () => {
	const terms = splitWordTerms("how get|use lua|(to verify)") ?? [];
	const fires = (m: string) => countMatches(m, terms, MatchPreset.wildcard) >= terms.length;
	expect(fires("how do I get to verify")).toBe(true);
	expect(fires("how do I use lua")).toBe(true);
	expect(fires("how do I get verify to work")).toBe(false);
	expect(fires("how do I get there")).toBe(false);
});
