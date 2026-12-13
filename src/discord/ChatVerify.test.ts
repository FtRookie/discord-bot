import { describe, expect, test } from "bun:test";
import { verifyAttempt } from "@/discord/ChatVerify.ts";

describe("a /verify pasted into chat", () => {
	test("is exactly the command, in either form", () => {
		expect(verifyAttempt("/verify BX29-KD34")).toBe("BX29-KD34");
		expect(verifyAttempt("/verify code:BX29-KD34")).toBe("BX29-KD34");
		expect(verifyAttempt("  /verify BX29-KD34\n")).toBe("BX29-KD34");
	});

	test("anything more, less or different is left alone", () => {
		for (const content of [
			"/verify BX29KD34",
			"/verify bx29-kd34",
			"/verify  BX29-KD34",
			"/verify code: BX29-KD34",
			"/verify BX29-KD34 please",
			"try /verify BX29-KD34",
			"/verify BX29-KD345",
			"/verify",
			"verify BX29-KD34",
		])
			expect(verifyAttempt(content)).toBeUndefined();
	});

	test("a vowel, 0 or 1 is not in the game's alphabet, so it is no code", () => {
		for (const content of [
			"/verify BA29-KD34",
			"/verify BX29-KDE4",
			"/verify BY29-KD34",
			"/verify B029-KD34",
			"/verify BX19-KD34",
		])
			expect(verifyAttempt(content)).toBeUndefined();
	});
});
