import { linkByRoblox } from "@/game/AccountLinks.ts";
import { grantAchievement } from "@/game/Grants.ts";
import { kafkaSubscribe } from "@/game/Kafka.ts";
import { onlineNow } from "@/game/PlayerSessions.ts";
import { db } from "@/util/Database.ts";

// players linked by /verify-member whom no game server has granted VERIFIED yet
db.run(`
	CREATE TABLE IF NOT EXISTS owed_verified (
		robloxId INTEGER PRIMARY KEY,
		since INTEGER NOT NULL
	);
`);

const JOIN_BACKFILL_MS = 15 * 60_000; // joins missed while the bot restarted
const ATTEMPT_DELAYS_MS = [5_000, 15_000, 30_000, 60_000]; // the game answers Nothing until the player has loaded

// robloxId → the newest delivery; a rejoin replaces the one still retrying for the session before
const delivering = new Map<number, symbol>();

export const isOwed = (robloxId: number): boolean =>
	db.query(`SELECT 1 FROM owed_verified WHERE robloxId = ?`).get(robloxId) !== null;

export function settleVerified(robloxId: number): void {
	db.query(`DELETE FROM owed_verified WHERE robloxId = ?`).run(robloxId);
}

/** Grants VERIFIED now, or when the player next joins; whether a game server confirmed it now */
export async function grantOrOweVerified(robloxId: number): Promise<boolean> {
	db.query(`INSERT OR IGNORE INTO owed_verified (robloxId, since) VALUES (?, ?)`).run(robloxId, Date.now());
	if (await attempt(robloxId)) return true;
	// their join has already been and gone, so it would not start a delivery
	if (onlineNow(robloxId)) void deliverOwed(robloxId);
	return false;
}

async function attempt(robloxId: number): Promise<boolean> {
	const granted = await grantAchievement(robloxId, "VERIFIED").catch((err: unknown) => {
		console.error(`[verify] could not send the owed VERIFIED to ${robloxId}:`, err);
		return false;
	});
	if (granted) settleVerified(robloxId);
	return granted;
}

/** Tries after each delay until a game server confirms; still owed for the next join when none does */
export async function deliverOwed(robloxId: number, delaysMs: readonly number[] = ATTEMPT_DELAYS_MS): Promise<void> {
	const delivery = Symbol();
	delivering.set(robloxId, delivery);
	for (const delay of delaysMs) {
		await Bun.sleep(delay);
		if (delivering.get(robloxId) !== delivery) return;
		if (!isOwed(robloxId)) break;
		if (!linkByRoblox(robloxId)) {
			settleVerified(robloxId);
			break;
		}
		if (await attempt(robloxId)) break;
	}
	if (delivering.get(robloxId) === delivery) delivering.delete(robloxId);
}

export function startOwedVerified(): void {
	kafkaSubscribe(
		["game.join_leave"],
		({ data }) => {
			const { userId, joined } = data as { userId: number; joined: boolean };
			if (joined && isOwed(userId)) void deliverOwed(userId);
		},
		JOIN_BACKFILL_MS,
	);
}
