import { describe, expect, test } from "bun:test";
import { unwrapSave } from "@/game/builds/SavedSlots.ts";

const save = { version: 40, blocks: [{ id: "block", loc: [0, 1.5, 0, [0, 0, 0]] }] };

describe("saves read from the backend", () => {
	test("every wrapping the backend stores unwraps to the blocks", () => {
		expect(unwrapSave(JSON.stringify(save))).toEqual(save);
		expect(unwrapSave({ data: JSON.stringify(JSON.stringify(save)) })).toEqual(save);
		const zstd = Buffer.from(Bun.zstdCompressSync(Buffer.from(JSON.stringify(save)))).toString("base64");
		expect(unwrapSave(JSON.stringify({ zstd }))).toEqual(save);
	});

	test("junk is not a save", () => {
		expect(unwrapSave(42)).toBeUndefined();
		expect(unwrapSave({ other: 1 })).toBeUndefined();
	});
});
