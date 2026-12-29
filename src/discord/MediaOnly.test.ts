import { expect, test } from "bun:test";
import { isMedia } from "@/discord/MediaOnly.ts";

test("images and videos count as media; other files don't", () => {
	expect(["image/png", "image/gif", "video/mp4"].every(isMedia)).toBe(true);
	expect(["audio/ogg", "application/zip", "text/plain", null, undefined].some(isMedia)).toBe(false);
});
