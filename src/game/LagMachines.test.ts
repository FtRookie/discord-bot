import { describe, expect, test } from "bun:test";
import { lagScore } from "@/game/LagMachines.ts";

const blocks = (id: string, n: number) => Array.from({ length: n }, () => ({ id }));

describe("lag machine score", () => {
	test("the heaviest weighted kind over the kinds present", () => {
		const sliders = lagScore([
			...blocks("tsliderdualplate", 286),
			...blocks("block", 2),
			...blocks("anchorblock", 1),
		]);
		expect(sliders).toEqual({ score: 286 / 3, kind: "tsliderdualplate", count: 286, kinds: 3 });
		const tnt = lagScore([...blocks("tnt", 99), ...blocks("block", 30), ...blocks("wedge", 10), ...blocks("x", 2)]);
		expect(tnt.score).toBeCloseTo((99 * 5) / 4);
		expect(tnt.kind).toBe("tnt");
	});

	test("kinds with no weight count for nothing, however many there are", () => {
		expect(lagScore(blocks("randomaccessmemory", 2000)).score).toBe(0);
		expect(lagScore([...blocks("smalllamp", 1664), ...blocks("block", 100)]).score).toBe(0);
		expect(lagScore([]).score).toBe(0);
	});

	test("a weighted kind wins over a more numerous unweighted one", () => {
		const score = lagScore([...blocks("block", 470), ...blocks("tnt", 200), ...blocks("speaker", 49)]);
		expect(score.kind).toBe("tnt");
		expect(score.score).toBeCloseTo((200 * 5) / 3);
	});
});
