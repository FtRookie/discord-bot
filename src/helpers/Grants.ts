import { CloseCommand } from "./AckServer.ts";
import { BackendRequest } from "./Backend.ts";
import { CreateCommand, PublishCommand } from "./GameCommands.ts";

export type BlockLimits = { readonly [blockId: string]: number };

type LimitsResponse = { readonly playerID: string; readonly blocks: BlockLimits };

/**
 * Set a player's per-block limit, online or not; an omitted `limit` removes the override. Written straight to
 * the database, which holds it as a pending change until the game pushes the row back carrying it, so no game
 * server's mirror can lose the write.
 *
 * The game's block list cannot be checked from here or from the database, so an id that is no block is stored
 * as given. Returns every limit the player holds afterwards.
 */
export async function GrantBlock(userId: number, blockId: string, limit?: number): Promise<BlockLimits> {
	const path = `/player/${userId}/blocks/${encodeURIComponent(blockId)}`;
	const result =
		limit === undefined
			? await BackendRequest<LimitsResponse>("DELETE", path)
			: await BackendRequest<LimitsResponse>("PUT", path, { limit });
	return result.blocks;
}

/** Raise a player's limit for `blockId` to `min` when it is below; a higher limit is left as it is */
export async function GrantAtLeast(userId: number, blockId: string, min: number): Promise<BlockLimits> {
	const blocks = await GetBlockGrants(userId);
	if ((blocks[blockId] ?? 0) >= min) return blocks;
	return GrantBlock(userId, blockId, min);
}

export async function GetBlockGrants(userId: number): Promise<BlockLimits> {
	return (await BackendRequest<LimitsResponse>("GET", `/player/${userId}/blocks`)).blocks;
}

type StorageResponse = { readonly playerID: string; readonly storage: number };

/** Characters a player may save on top of the game's storage cap; 0 revokes. Held pending like a block grant. */
export async function GrantStorage(userId: number, storage: number): Promise<number> {
	const path = `/player/${userId}/storage`;
	const result =
		storage === 0
			? await BackendRequest<StorageResponse>("DELETE", path)
			: await BackendRequest<StorageResponse>("PUT", path, { storage });
	return result.storage;
}

export async function GetStorageGrant(userId: number): Promise<number> {
	return (await BackendRequest<StorageResponse>("GET", `/player/${userId}/storage`)).storage;
}

/**
 * Broadcast so whichever server holds the player pulls the change now rather than on their next join. Nothing
 * waits for acks: a failed push stays in the command log, and the game's catch-up poll delivers it late.
 */
export async function RefreshPlayer(userId: number): Promise<void> {
	const command = CreateCommand("refreshPlayer", { userId });
	await PublishCommand(command).catch(() => {});
	CloseCommand(command.id);
}

/** Broadcast so whichever server holds the player completes the achievement; a player in no server misses it */
export async function GrantAchievement(userId: number, achievementId: string): Promise<void> {
	const command = CreateCommand("grantAchievement", { userId, achievementId });
	await PublishCommand(command).catch(() => {});
	CloseCommand(command.id);
}
