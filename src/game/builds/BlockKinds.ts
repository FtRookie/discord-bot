import type { SaveBlock } from "@/game/builds/BuildsUpload.ts";

/** How many of each block kind, most used first, ties by name */
export function kindCounts(blocks: Pick<SaveBlock, "id">[]): [string, number][] {
	const counts = new Map<string, number>();
	for (const block of blocks) counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
	return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

// the plane the tutorial has every player build, as a save holds it
const TUTORIAL_PLANE: Record<string, number> = {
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

/** Exactly the tutorial's plane, block for block by kind */
export function isTutorialPlane(blocks: Pick<SaveBlock, "id">[]): boolean {
	const entries = kindCounts(blocks);
	return (
		entries.length === Object.keys(TUTORIAL_PLANE).length && entries.every(([id, n]) => TUTORIAL_PLANE[id] === n)
	);
}

/**
 * One kind a line with its count right-aligned, ending in `+N more` once the next line would pass `maxChars`; the
 * tutorial's plane is named instead
 */
export function kindLines(blocks: Pick<SaveBlock, "id">[], maxChars: number): string[] {
	if (isTutorialPlane(blocks)) return ["Tutorial plane"];
	const entries = kindCounts(blocks);
	const width = String(entries[0]?.[1] ?? 0).length;
	const lines: string[] = [];
	let used = 0;
	for (const [i, [id, n]] of entries.entries()) {
		const line = `${String(n).padStart(width)}  ${id}`;
		const rest = entries.length - i - 1;
		const tail = rest > 0 ? `\n+${rest} more`.length : 0;
		if (used + line.length + 1 + tail > maxChars) {
			lines.push(`+${entries.length - i} more`);
			break;
		}
		lines.push(line);
		used += line.length + 1;
	}
	return lines;
}
