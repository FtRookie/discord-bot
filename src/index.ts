import { Client, Events, GatewayIntentBits, type Guild, Partials } from "discord.js";
import { Config, env } from "./Config.ts";
import { Commands } from "./command/Commands.ts";
import { runCommand } from "./command/Dispatch.ts";
import { startBuildNotifications } from "./discord/BuildNotifications.ts";
import { syncCommandPermissions } from "./discord/CommandPerms.ts";
import { startHoneypot } from "./discord/Honeypot.ts";
import { LogColor, logEvent, startLog } from "./discord/Log.ts";
import { startMessageLog } from "./discord/MessageLog.ts";
import { ensureRole, syncPermissionRoles } from "./discord/Permissions.ts";
import { startReminders } from "./discord/Reminders.ts";
import { startVoiceRooms } from "./discord/VoiceRooms.ts";
import { startAccountLinks } from "./game/AccountLinks.ts";
import { startKafkaAcks } from "./game/Acks.ts";
import { startGameAlerts } from "./game/GameAlerts.ts";
import { startGameChannel } from "./game/GameChannel.ts";
import { startWatchers } from "./game/Publish.ts";
import { respondToMessage } from "./responses/MessageResponder.ts";
import { seedBuiltinRules } from "./responses/PhraseResponses.ts";

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.MessageContent,
		GatewayIntentBits.GuildVoiceStates, // the voice hub rooms
	],
	// so /log still hears about deletes and edits of messages sent before the bot last started
	partials: [Partials.Message],
});

client.once(Events.ClientReady, async (c) => {
	console.log(`Logged in as ${c.user.tag}`);
	// each on its own, so one that throws (a missing env var, a port in use) does not leave the rest unstarted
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
	start("game alerts", startGameAlerts);
	start("reminders", () => startReminders(client));
	start("build notifications", () => startBuildNotifications(client));
	start("honeypot", () => startHoneypot(client));
	start("voice rooms", () => startVoiceRooms(client));
	start("phrase rules", seedBuiltinRules);

	// old implementations registered per-guild; everything is global now
	await Promise.all(c.guilds.cache.map((g) => (g.id === Config.discord.guildId ? g.commands.set([]) : leave(g))));
	await c.application.commands.set(Commands.map((command) => command.data.toJSON()));

	const guild = c.guilds.cache.get(Config.discord.guildId);
	if (guild) {
		// before the permission sync: a deny for a role that doesn't exist yet is silently skipped
		for (const command of Commands) {
			if (command.hiddenFromRole) await ensureRole(guild, command.hiddenFromRole);
		}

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
client.on(Events.MessageCreate, respondToMessage);

// otherwise one stray rejection takes the whole bot down
process.on("unhandledRejection", (reason) => console.error("Unhandled promise rejection:", reason));
// an "error" event with no listener is thrown by the emitter
client.on(Events.Error, (err) => console.error("[discord] client error:", err));

// clean gateway logout on systemctl restart/stop, rather than an abrupt disconnect
for (const signal of ["SIGTERM", "SIGINT"] as const) {
	process.on(signal, () => {
		client.destroy();
		process.exit(0);
	});
}

await client.login(env("DISCORD_TOKEN"));
