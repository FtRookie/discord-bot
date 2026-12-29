import { Client, Events, GatewayIntentBits, type Guild, Partials } from "discord.js";
import { Config, env } from "@/Config.ts";
import { Commands } from "@/command/Commands.ts";
import { runCommand } from "@/command/Dispatch.ts";
import { startBuildNotifications } from "@/discord/BuildNotifications.ts";
import { verifyFromChat } from "@/discord/ChatVerify.ts";
import { syncCommandPermissions } from "@/discord/CommandPerms.ts";
import { startHoneypot } from "@/discord/Honeypot.ts";
import { LogColor, logEvent, startLog } from "@/discord/Log.ts";
import { enforceMediaOnly } from "@/discord/MediaOnly.ts";
import { startMessageLog } from "@/discord/MessageLog.ts";
import { syncPermissionRoles } from "@/discord/Permissions.ts";
import { startReminders } from "@/discord/Reminders.ts";
import { startVoiceRooms } from "@/discord/VoiceRooms.ts";
import { startAccountLinks } from "@/game/AccountLinks.ts";
import { startKafkaAcks } from "@/game/Acks.ts";
import { startDonators } from "@/game/Donators.ts";
import { relayChat } from "@/game/FeedChat.ts";
import { startGameAlerts } from "@/game/GameAlerts.ts";
import { startGameChannel } from "@/game/GameChannel.ts";
import { startKafkaFeeds } from "@/game/KafkaFeeds.ts";
import { startOwedVerified } from "@/game/OwedVerified.ts";
import { startPlayerSessions } from "@/game/PlayerSessions.ts";
import { startWatchers } from "@/game/Publish.ts";
import { respondToMessage } from "@/responses/MessageResponder.ts";
import { seedBuiltinRules } from "@/responses/PhraseResponses.ts";

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.MessageContent,
		GatewayIntentBits.GuildVoiceStates,
	],
	partials: [Partials.Message], // so /log sees deletes and edits of messages sent before the last start
});

client.once(Events.ClientReady, async (c) => {
	console.log(`Logged in as ${c.user.tag}`);
	const start = (name: string, fn: () => void) => {
		try {
			fn();
		} catch (err) {
			console.error(`[startup] ${name} failed to start:`, err);
			void logEvent("Startup failed", LogColor.Failed, [`**${name}** did not start; check the bot logs.`]);
		}
	};
	start("log", () => startLog(client)); // first: logEvent posts nothing until it has run
	start("message log", () => startMessageLog(client));
	start("watchers", () => startWatchers(client));
	start("game channel", startGameChannel);
	start("Kafka acks", startKafkaAcks);
	start("account links", startAccountLinks);
	start("player sessions", startPlayerSessions);
	start("owed verifications", startOwedVerified);
	start("donators", () => startDonators(client));
	start("game alerts", startGameAlerts);
	start("kafka feeds", () => startKafkaFeeds(client));
	start("reminders", () => startReminders(client));
	start("build notifications", () => startBuildNotifications(client));
	start("honeypot", () => startHoneypot(client));
	start("voice rooms", () => startVoiceRooms(client));
	start("phrase rules", seedBuiltinRules);

	// clears leftover per-guild registrations; commands are registered globally
	await Promise.all(c.guilds.cache.map((g) => (g.id === Config.discord.guildId ? g.commands.set([]) : leave(g))));
	await c.application.commands.set(Commands.map((command) => command.data.toJSON()));

	const guild = c.guilds.cache.get(Config.discord.guildId);
	if (guild) {
		const roleForBit = await syncPermissionRoles(guild);
		await syncCommandPermissions(guild, Commands, roleForBit);
	}
});

async function leave(guild: Guild): Promise<void> {
	await guild.leave().catch(() => {});
	await logEvent("Left a server", LogColor.System, [
		`**${guild.name}** (${guild.id}) — the bot only stays in its own server.`,
	]);
}

client.on(Events.GuildCreate, async (guild) => {
	if (guild.id !== Config.discord.guildId) await leave(guild);
});

client.on(Events.InteractionCreate, runCommand);
client.on(Events.MessageCreate, enforceMediaOnly);
client.on(Events.MessageCreate, verifyFromChat);
client.on(Events.MessageCreate, respondToMessage);
client.on(Events.MessageCreate, relayChat);

// an unhandled rejection would otherwise exit the process
process.on("unhandledRejection", (reason) => console.error("Unhandled promise rejection:", reason));
// an "error" event with no listener is thrown by the emitter
client.on(Events.Error, (err) => console.error("[discord] client error:", err));

// clean gateway logout on systemctl stop/restart
for (const signal of ["SIGTERM", "SIGINT"] as const) {
	process.on(signal, () => {
		client.destroy();
		process.exit(0);
	});
}

await client.login(env("DISCORD_TOKEN"));
