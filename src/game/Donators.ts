import type { Client, Guild } from "discord.js";
import { Config } from "@/Config.ts";
import { linkByRoblox } from "@/game/AccountLinks.ts";
import { kafkaSubscribe } from "@/game/Kafka.ts";
import { db } from "@/util/Database.ts";

// Roblox accounts that have donated in game, from game.donation
db.run(`
	CREATE TABLE IF NOT EXISTS donators (
		robloxId INTEGER PRIMARY KEY,
		since INTEGER NOT NULL
	);
`);

/** When the account first donated, as far as the bot has seen; undefined if it never has */
export function donatorSince(robloxId: number): number | undefined {
	const row = db.query(`SELECT since FROM donators WHERE robloxId = ?`).get(robloxId) as { since: number } | null;
	return row?.since;
}

/** Records a donation; true the first time the account donates */
export function recordDonator(robloxId: number, at: number): boolean {
	return db.query(`INSERT OR IGNORE INTO donators (robloxId, since) VALUES (?, ?)`).run(robloxId, at).changes > 0;
}

/** Gives the Discord member the donator role, if they have one */
export async function addDonatorRole(guild: Guild, discordId: string): Promise<void> {
	const member = await guild.members.fetch(discordId).catch(() => null);
	await member?.roles.add(Config.discord.donatorRoleId).catch((err: unknown) => {
		console.error(`[donators] could not give ${discordId} the donator role:`, err);
	});
}

export function startDonators(client: Client): void {
	kafkaSubscribe(
		["game.donation"],
		({ data, at }) => {
			const { userId } = data as { userId: number };
			// only a first donation gives the role, so a role taken away is not handed back by a later one or a replay
			if (!recordDonator(userId, at)) return;
			const link = linkByRoblox(userId);
			const guild = client.guilds.cache.get(Config.discord.guildId);
			if (link && guild) void addDonatorRole(guild, link.discordId);
		},
		Config.kafka.retentionMs,
	);
}
