import { closeCommand } from "@/game/Acks.ts";
import { backendRequest, PlayerNotFound } from "@/game/Backend.ts";
import { createCommand, publishCommand } from "@/game/GameCommands.ts";

type BlockLimits = { readonly [blockId: string]: number };

type LimitsResponse = { readonly playerID: string; readonly blocks: BlockLimits };

/** Player online or not; omitted `limit` removes the override. Unknown block ids are stored as given */
export async function grantBlock(userId: number, blockId: string, limit?: number): Promise<BlockLimits> {
	const path = `/player/${userId}/blocks/${encodeURIComponent(blockId)}`;
	// DB holds it pending until the game pushes the row back carrying it, so no server's mirror can lose the write
	const result =
		limit === undefined
			? await backendRequest<LimitsResponse>("DELETE", path)
			: await backendRequest<LimitsResponse>("PUT", path, { limit });
	return result.blocks;
}

export async function grantAtLeast(userId: number, blockId: string, min: number): Promise<BlockLimits> {
	const blocks = await getBlockGrants(userId);
	if ((blocks[blockId] ?? 0) >= min) return blocks;
	return grantBlock(userId, blockId, min);
}

// a player who has never saved has no grants; a PUT creates their row
const orNone =
	<T>(none: T) =>
	(err: unknown) => {
		if (err instanceof PlayerNotFound) return none;
		throw err;
	};

export async function getBlockGrants(userId: number): Promise<BlockLimits> {
	return backendRequest<LimitsResponse>("GET", `/player/${userId}/blocks`).then((r) => r.blocks, orNone({}));
}

type StorageResponse = { readonly playerID: string; readonly storage: number };

/** `storage`: characters on top of the game's storage cap; 0 revokes. Held pending like a block grant. */
export async function grantStorage(userId: number, storage: number): Promise<number> {
	const path = `/player/${userId}/storage`;
	const result =
		storage === 0
			? await backendRequest<StorageResponse>("DELETE", path)
			: await backendRequest<StorageResponse>("PUT", path, { storage });
	return result.storage;
}

export async function getStorageGrant(userId: number): Promise<number> {
	return backendRequest<StorageResponse>("GET", `/player/${userId}/storage`).then((r) => r.storage, orNone(0));
}

/** Whichever server holds the player pulls the change now rather than on their next join */
export async function refreshPlayer(userId: number): Promise<void> {
	const command = createCommand("refreshPlayer", { userId });
	await publishCommand(command).catch(() => {}); // no ack wait: the catch-up poll delivers a failed push late
	closeCommand(command.id);
}

/** A player in no server misses it. */
export async function grantAchievement(userId: number, achievementId: string): Promise<void> {
	const command = createCommand("grantAchievement", { userId, achievementId });
	await publishCommand(command).catch(() => {});
	closeCommand(command.id);
}

export const LUA_BLOCK_ID = "luacircuit";

/** Kept in the player's row, which the game serves publicly: only what the banned player is shown goes in it */
export type PlayerBan = { readonly reason: string; readonly until?: number; readonly soft: boolean };

type BanResponse = { readonly playerID: string; readonly ban: PlayerBan | false };

/** `false` lifts it. Held pending like a block grant; follow with `refreshPlayer` to kick a player who is online */
export async function setPlayerBan(userId: number, ban: PlayerBan | false): Promise<PlayerBan | false> {
	const path = `/player/${userId}/ban`;
	const result =
		ban === false
			? await backendRequest<BanResponse>("DELETE", path)
			: await backendRequest<BanResponse>("PUT", path, ban);
	return result.ban;
}

/** Only a ban still in force; one that has run out reads as `false` */
export async function getPlayerBan(userId: number): Promise<PlayerBan | false> {
	return backendRequest<BanResponse>("GET", `/player/${userId}/ban`).then((r) => r.ban, orNone(false));
}
