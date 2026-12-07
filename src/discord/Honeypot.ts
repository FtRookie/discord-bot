import { type Client, EmbedBuilder, Events, type Message } from "discord.js";
import { Config } from "@/Config.ts";
import { LogColor, log, when, who } from "@/discord/Log.ts";
import { sweepAll } from "@/discord/MessageLog.ts";
import { permsOf } from "@/discord/Permissions.ts";
import { db } from "@/util/Database.ts";

let client: Client;

// a compromised account posts to every channel at once, so several trap messages can arrive before the ban lands
const banning = new Set<string>();

type PendingUnban = { userId: string; guildId: string; unbanAt: number };

// no human has a reason to post in the honeypot; compromised accounts and spam bots post in every channel they see
async function trap(message: Message): Promise<void> {
	if (message.channelId !== Config.honeypot.channelId) return;
	if (message.author.bot || message.system || !message.inGuild()) return;
	if (permsOf(message.author.id) !== 0) return; // staff exempt, so testing never costs anyone membership

	const { author, guild } = message;
	if (banning.has(author.id)) return;
	banning.add(author.id);
	try {
		// fetched for the hierarchy check only; a user who already left has no roles to outrank the bot with
		const member = message.member ?? (await guild.members.fetch(author.id).catch(() => null));
		if (member && !member.bannable) {
			console.warn(
				`[honeypot] cannot ban ${author.tag}: they own the guild, outrank the bot, or the bot is missing ` +
					"Ban Members",
			);
			await message.delete().catch(() => {});
			await log(
				new EmbedBuilder()
					.setColor(LogColor.Failed)
					.setTitle("Honeypot: could not ban")
					.setDescription(`${who(author)} posted in <#${message.channelId}> but outranks the bot.`)
					.addFields({ name: "Message", value: message.content.slice(0, 1024) || "*no text*" }),
			);
			return;
		}

		// the ban's message purge covers this one too, across every channel
		await guild.bans.create(author.id, {
			deleteMessageSeconds: Config.honeypot.deleteMessageSeconds,
			reason: "Posted in the honeypot channel (likely a compromised account)",
		});
		// temporary: long enough to clean up, short enough that a hacked real person can come back
		const pending = { userId: author.id, guildId: guild.id, unbanAt: Date.now() + Config.honeypot.banMs };
		db.query(`INSERT OR REPLACE INTO honeypot_bans (userId, guildId, unbanAt) VALUES (?, ?, ?)`).run(
			pending.userId,
			pending.guildId,
			pending.unbanAt,
		);
		schedule(pending);
		// the ban's purge may not send a delete event per message, so check every archived channel directly
		setTimeout(() => void sweepAll(), 5000);
		console.log(`[honeypot] banned ${author.tag} (${author.id}) until ${new Date(pending.unbanAt).toISOString()}`);
		await log(
			new EmbedBuilder()
				.setColor(LogColor.Ban)
				.setTitle("Honeypot ban")
				.addFields(
					{ name: "User", value: who(author) },
					{ name: "Banned", value: when(Date.now()), inline: true },
					{ name: "Unban", value: when(pending.unbanAt), inline: true },
					{ name: "Message", value: message.content.slice(0, 1024) || "*no text*" },
				),
		);
	} catch (err) {
		console.error(`[honeypot] banning ${author.tag} failed:`, err);
	} finally {
		banning.delete(author.id);
	}
}

function schedule(pending: PendingUnban): void {
	setTimeout(() => void unban(pending), Math.max(0, pending.unbanAt - Date.now()));
}

async function unban(pending: PendingUnban): Promise<void> {
	// a later re-ban replaces the row with a later time; only the latest one unbans
	const row = db.query(`SELECT unbanAt FROM honeypot_bans WHERE userId = ?`).get(pending.userId) as {
		unbanAt: number;
	} | null;
	if (row?.unbanAt !== pending.unbanAt) return;

	// dropped first, so a failure (already unbanned by hand, bot removed) can't retry every boot
	db.query(`DELETE FROM honeypot_bans WHERE userId = ?`).run(pending.userId);
	try {
		const guild = await client.guilds.fetch(pending.guildId);
		await guild.bans.remove(pending.userId, "Honeypot ban expired");
		console.log(`[honeypot] unbanned ${pending.userId}`);
		await log(
			new EmbedBuilder()
				.setColor(LogColor.Lift)
				.setTitle("Honeypot unban")
				.setDescription(`<@${pending.userId}> (${pending.userId}) — their honeypot ban expired.`),
		);
	} catch (err) {
		console.error(`[honeypot] unbanning ${pending.userId} failed (already unbanned?):`, err);
	}
}

export function startHoneypot(c: Client): void {
	client = c;
	const pending = db.query(`SELECT userId, guildId, unbanAt FROM honeypot_bans`).all() as PendingUnban[];
	for (const p of pending) schedule(p); // ones due while the bot was down fire immediately
	client.on(Events.MessageCreate, (message) => void trap(message));
}
