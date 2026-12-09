import { describe, expect, test } from "bun:test";
import { isTutorialPlane, kindLines } from "@/game/builds/BlockKinds.ts";

const blocks = (counts: Record<string, number>) =>
	Object.entries(counts).flatMap(([id, n]) => Array.from({ length: n }, () => ({ id })));

const PLANE = {
	wing1x1: 7,
	servomotorblock: 6,
	oldwheel: 3,
	bearingshaft: 2,
	block: 2,
	wedge1x1: 2,
	wedgewing1x1: 2,
	flightcontroller: 1,
	smallhingeblock: 1,
	smallrocketengine: 1,
	vehicleseat: 1,
};

describe("block kinds", () => {
	test("the unmodified tutorial plane is named instead of listed", () => {
		expect(kindLines(blocks(PLANE), 1000)).toEqual(["Tutorial plane"]);
	});

	test("one block more, less or swapped is listed as usual", () => {
		expect(isTutorialPlane(blocks({ ...PLANE, wing1x1: 8 }))).toBe(false);
		expect(isTutorialPlane(blocks({ ...PLANE, vehicleseat: 0 }))).toBe(false);
		expect(isTutorialPlane(blocks({ ...PLANE, tnt: 1 }))).toBe(false);
		expect(kindLines(blocks({ ...PLANE, block: 3 }), 1000)[0]).toBe("7  wing1x1");
	});
});
