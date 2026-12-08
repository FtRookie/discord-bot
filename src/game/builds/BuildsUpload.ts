/** A block as a save stores it (BlocksSerializer.objectToJson); only what the picture needs */
export type SaveBlock = {
	id: string;
	loc: [number, number, number, [number, number, number]];
	scl?: string;
	col?: string;
	mat?: number;
	/** crossed in unchecked: read each value as unknown */
	config?: { [key: string]: { config?: unknown } | undefined };
};
/** `slot` names a saved slot read in place of a live plot; `error` says why such a slot has no blocks */
export type UploadedPlot = { ownerId: number; origin: number[]; blocks: SaveBlock[]; slot?: string; error?: string };
/** One server's upload: occupied plots, and how many blocks it left out to stay under its cap */
export type BuildsUpload = { plots: UploadedPlot[]; truncated: number };

/** The most blocks one upload may hold */
export const MAX_BLOCKS = 20_000; // the game sends at most this many per server
export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Validates an upload; a malformed block is dropped rather than surface as NaN in the rasterizer */
export function parseBuildsUpload(raw: unknown): BuildsUpload | string {
	if (typeof raw !== "object" || raw === null) return "not an object";
	const body = raw as { plots?: unknown; truncated?: unknown };
	if (!Array.isArray(body.plots) || body.plots.length > 64) return "plots is not a short list";

	const plots: UploadedPlot[] = [];
	let total = 0;
	for (const p of body.plots as {
		ownerId?: unknown;
		origin?: unknown;
		blocks?: unknown;
		slot?: unknown;
		error?: unknown;
	}[]) {
		if (!isNum(p?.ownerId) || !Array.isArray(p.origin) || p.origin.length !== 12 || !p.origin.every(isNum))
			return "a plot is malformed";
		if (!Array.isArray(p.blocks)) return "a plot has no block list";
		total += p.blocks.length;
		if (total > MAX_BLOCKS) return `more than ${MAX_BLOCKS} blocks`;

		const blocks = (p.blocks as Record<string, unknown>[]).filter((b) => {
			const loc = b?.loc as unknown[] | undefined;
			const angles = loc?.[3] as unknown[] | undefined;
			return (
				typeof b?.id === "string" &&
				Array.isArray(loc) &&
				loc.slice(0, 3).every((v) => isNum(v) && Math.abs(v) < 1e5) &&
				Array.isArray(angles) &&
				angles.length === 3 &&
				angles.every(isNum) &&
				(b.scl === undefined || typeof b.scl === "string") &&
				(b.col === undefined || (typeof b.col === "string" && /^[0-9a-f]{6,8}$/i.test(b.col))) &&
				(b.mat === undefined || isNum(b.mat))
			);
		}) as SaveBlock[];
		const text = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : undefined);
		plots.push({
			ownerId: p.ownerId,
			origin: p.origin as number[],
			blocks,
			slot: text(p.slot),
			error: text(p.error),
		});
	}

	const truncated = isNum(body.truncated) && body.truncated > 0 ? Math.floor(body.truncated) : 0;
	return { plots, truncated };
}
