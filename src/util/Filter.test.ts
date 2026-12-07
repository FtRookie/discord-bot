import { describe, expect, test } from "bun:test";
import { screen } from "@/util/Filter.ts";

describe("the broadcast word filter", () => {
	test("clean words that contain a listed word pass", () => {
		for (const text of [
			"assassin",
			"first class",
			"spicy food",
			"the arsenal",
			"a cocktail",
			"Nigeria",
			"document",
			"fire retardant",
			"Fukushima",
			"Fukuoka",
			"Niigata",
			"hello world",
		]) {
			expect(screen(text)).toBeUndefined();
		}
	});

	test("listed words are caught, with suffixes, stretched letters and leetspeak", () => {
		for (const text of [
			"oh shit",
			"this is shitty",
			"shiiiit",
			"sh1t",
			"you retard",
			"that's retarded",
			"fuk this",
			"niga",
			"niiiga",
			"cum",
		]) {
			expect(screen(text)).toBeDefined();
		}
	});

	test("the snippet marks the hit in the original text", () => {
		expect(screen("well SHIIT happens")?.snippet).toBe("well »SHIIT« happens");
	});
});
