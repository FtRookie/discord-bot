import type { SaveBlock } from "@/game/builds/BuildsUpload.ts";

/** How many of each block kind, most used first, ties by name */
export function kindCounts(blocks: Pick<SaveBlock, "id">[]): [string, number][] {
	const counts = new Map<string, number>();
	for (const block of blocks) counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
	return [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
}

/** One kind a line with its count right-aligned, ending in `+N more` once the next line would pass `maxChars` */
export function kindLines(blocks: Pick<SaveBlock, "id">[], maxChars: number): string[] {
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
