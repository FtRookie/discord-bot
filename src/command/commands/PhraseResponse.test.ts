import { describe, expect, test } from "bun:test";
import { UserError } from "../../util/Errors.ts";
import { Match } from "../../util/StringMatch.ts";
import { parseFlags, toBinary } from "./PhraseResponse.ts";

describe("the /phrase-response flag override", () => {
	test("all seven flags can be set, Stem last", () => {
		expect(parseFlags("1010001")).toBe(Match.Normalized | Match.Wildcard | Match.Stem);
		expect(toBinary(parseFlags("1111111"))).toBe("1111111");
	});

	test("a shorter override leaves the remaining flags off", () => {
		expect(parseFlags("101")).toBe(Match.Normalized | Match.Wildcard);
		expect(toBinary(parseFlags("101"))).toBe("1010000");
	});

	test("anything but 1 to 7 binary digits is refused", () => {
		for (const bad of ["", "10100001", "102", "abc"]) expect(() => parseFlags(bad)).toThrow(UserError);
	});
});
