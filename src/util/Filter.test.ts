import { describe, expect, test } from "bun:test";
import { screen } from "./Filter.ts";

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
			"shiitake mushrooms",
			"Fukushima",
			"Fukuoka",
			"Niigata",
			"summa cum laude",
			"Magna Cum Laude",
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

	test("a clean word does not hide a listed word later in the text", () => {
		expect(screen("shiitake is shit")?.word).toBe("shit");
	});

	test("the snippet marks the hit in the original text", () => {
		expect(screen("well SHIIT happens")?.snippet).toBe("well »SHIIT« happens");
	});
});
