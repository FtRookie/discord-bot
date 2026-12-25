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

type BackendRead = { ok: boolean; missing: boolean; status: number; body: unknown };

async function readFrom(base: string, path: string): Promise<BackendRead | string> {
	try {
		const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(Config.backend.timeoutMs) });
		const body = (await res.json().catch(() => undefined)) as unknown;
		const missing = res.status === 404 || (body as { err_type?: string } | undefined)?.err_type === "NOT_FOUND";
		return { ok: res.ok && body !== undefined && !missing, missing, status: res.status, body };
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
}

// the first source that has it answers; one that fails or lacks it passes to the next
async function readBackend(path: string): Promise<BackendRead> {
	let missing: BackendRead | undefined;
	let failed: BackendRead | undefined;
	let unreachable = "no source configured";
	for (const base of Config.backend.readUrls) {
		const read = await readFrom(base, path);
		if (typeof read === "string") {
			console.error(`[backend] ${base}${path} unreachable: ${read}`);
			unreachable = read;
			continue;
		}
		if (read.ok) return read;
		if (read.missing) missing ??= read;
		else {
			console.error(`[backend] ${base}${path} responded ${read.status}`);
			failed ??= read;
		}
	}
	const answer = missing ?? failed;
	if (!answer) throw new UserError(`Could not reach the database: ${unreachable}`);
	return answer;
}

export type SlotSummary = { index: number; name: string; blocks: number };

/** Every save slot the backend holds for a player, by the game's index; empty for a player with none */
export async function readSlotList(userId: number): Promise<SlotSummary[]> {
	const read = await readBackend(`/player/${userId}`);
	if (read.missing) return [];
	if (!read.ok) throw new UserError(`The database responded ${read.status} for that player.`);
	const body = read.body as { data?: { slots?: Partial<SlotSummary>[] } };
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
	const read = await readBackend(`/save/${userId}/${index}`);
	if (read.missing) return undefined;
	if (!read.ok) throw new UserError(`The database responded ${read.status} for that save.`);

	let save: Save | undefined;
	try {
		save = unwrapSave(read.body);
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
