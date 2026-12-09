import { Config } from "@/Config.ts";
import { type BuildsUpload, MAX_BLOCKS, parseBuildsUpload } from "@/game/builds/BuildsUpload.ts";
import { UserError } from "@/util/Errors.ts";

const IDENTITY = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]; // a save's blocks are relative to the plot's centre
/** The first save version whose blocks look as they load: v36 rescaled elongated blocks, v35 renamed one */
export const SAVE_VERSION_AS_LOADED = 36;

type Save = { version: number; blocks: unknown[] };

/** Unwraps a row as the backend stores it, as the game's ExternalDatabase.parseData does; undefined for junk */
export function unwrapSave(raw: unknown): Save | undefined {
	let node = raw;
	for (let i = 0; i < 8; i++) {
		if (typeof node === "string") {
			node = JSON.parse(node);
			continue;
		}
		if (typeof node !== "object" || node === null) return undefined;
		const row = node as { blocks?: unknown; data?: unknown; zstd?: unknown; version?: unknown };
		if (Array.isArray(row.blocks))
			return { version: typeof row.version === "number" ? row.version : 0, blocks: row.blocks };
		if (typeof row.zstd === "string") {
			node = new TextDecoder().decode(Bun.zstdDecompressSync(Buffer.from(row.zstd, "base64")));
			continue;
		}
		if (row.data === undefined) return undefined;
		node = row.data;
	}
	return undefined;
}

export type SlotSummary = { index: number; name: string; blocks: number };

/** Every save slot the backend holds for a player, by the game's index; empty for a player with none */
export async function readSlotList(userId: number): Promise<SlotSummary[]> {
	const res = await fetch(`${Config.backend.baseUrl}/player/${userId}`, {
		signal: AbortSignal.timeout(Config.backend.timeoutMs),
	}).catch((err: unknown) => {
		throw new UserError(`Could not reach the database: ${err instanceof Error ? err.message : err}`);
	});
	const body = (await res.json().catch(() => undefined)) as
		| { err_type?: string; data?: { slots?: Partial<SlotSummary>[] } }
		| undefined;
	if (body?.err_type === "NOT_FOUND" || res.status === 404) return [];
	if (!res.ok || body === undefined) throw new UserError(`The database responded ${res.status} for that player.`);
	return (body.data?.slots ?? [])
		.filter((s): s is SlotSummary => typeof s.index === "number")
		.map((s) => ({ index: s.index, name: typeof s.name === "string" ? s.name : "", blocks: Number(s.blocks) || 0 }))
		.sort((a, b) => a.index - b.index);
}

/**
 * A save slot straight from the backend, in the shape a live /builds upload has; undefined when nothing is saved
 * there. `index` is the game's own: Slot 1 is 0. The "Last run" slot lives only in Roblox's datastore, not here
 */
export async function readSavedSlot(
	userId: number,
	index: number,
): Promise<{ upload: BuildsUpload; version: number } | undefined> {
	const res = await fetch(`${Config.backend.baseUrl}/save/${userId}/${index}`, {
		signal: AbortSignal.timeout(Config.backend.timeoutMs),
	}).catch((err: unknown) => {
		throw new UserError(`Could not reach the database: ${err instanceof Error ? err.message : err}`);
	});
	const body = (await res.json().catch(() => undefined)) as unknown;
	if ((body as { err_type?: string } | undefined)?.err_type === "NOT_FOUND" || res.status === 404) return undefined;
	if (!res.ok || body === undefined) throw new UserError(`The database responded ${res.status} for that save.`);

	let save: Save | undefined;
	try {
		save = unwrapSave(body);
	} catch {}
	if (!save) throw new UserError("That save is in a form the bot can't read.");
	if (save.blocks.length === 0) return undefined;

	const parsed = parseBuildsUpload({
		plots: [{ ownerId: userId, origin: IDENTITY, blocks: save.blocks.slice(0, MAX_BLOCKS) }],
		truncated: Math.max(0, save.blocks.length - MAX_BLOCKS),
	});
	if (typeof parsed === "string") throw new UserError(`That save is malformed: ${parsed}.`);
	return { upload: parsed, version: save.version };
}
