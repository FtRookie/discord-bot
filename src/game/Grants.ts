import { CloseCommand } from "./Acks.ts";
import { BackendRequest } from "./Backend.ts";
import { CreateCommand, PublishCommand } from "./GameCommands.ts";

export type BlockLimits = { readonly [blockId: string]: number };

type LimitsResponse = { readonly playerID: string; readonly blocks: BlockLimits };

/** Player online or not; omitted `limit` removes the override. Unknown block ids are stored as given */
export async function GrantBlock(userId: number, blockId: string, limit?: number): Promise<BlockLimits> {
	const path = `/player/${userId}/blocks/${encodeURIComponent(blockId)}`;
	// DB holds it pending until the game pushes the row back carrying it, so no server's mirror can lose the write
	const result =
		limit === undefined
			? await BackendRequest<LimitsResponse>("DELETE", path)
			: await BackendRequest<LimitsResponse>("PUT", path, { limit });
	return result.blocks;
}

export async function GrantAtLeast(userId: number, blockId: string, min: number): Promise<BlockLimits> {
	const blocks = await GetBlockGrants(userId);
	if ((blocks[blockId] ?? 0) >= min) return blocks;
	return GrantBlock(userId, blockId, min);
}

export async function GetBlockGrants(userId: number): Promise<BlockLimits> {
	return (await BackendRequest<LimitsResponse>("GET", `/player/${userId}/blocks`)).blocks;
}

type StorageResponse = { readonly playerID: string; readonly storage: number };

// `storage`: characters on top of the game's storage cap; 0 revokes. Held pending like a block grant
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

/** Whichever server holds the player pulls the change now rather than on their next join */
export async function RefreshPlayer(userId: number): Promise<void> {
	const command = CreateCommand("refreshPlayer", { userId });
	await PublishCommand(command).catch(() => {}); // no ack wait: the catch-up poll delivers a failed push late
	CloseCommand(command.id);
}

// a player in no server misses it
export async function GrantAchievement(userId: number, achievementId: string): Promise<void> {
	const command = CreateCommand("grantAchievement", { userId, achievementId });
	await PublishCommand(command).catch(() => {});
	CloseCommand(command.id);
}

export const LUA_BLOCK_ID = "luacircuit";
