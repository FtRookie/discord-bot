import { Client, Events, GatewayIntentBits, type Guild, Partials } from "discord.js";
import { Config, Env } from "./Config.ts";
import { Commands } from "./command/Commands.ts";
import { RunCommand } from "./command/Dispatch.ts";
import { StartBuildNotifications } from "./discord/BuildNotifications.ts";
import { SyncCommandPermissions } from "./discord/CommandPerms.ts";
import { StartHoneypot } from "./discord/Honeypot.ts";
import { LogColor, LogEvent, StartLog } from "./discord/Log.ts";
import { StartMessageLog } from "./discord/MessageLog.ts";
import { EnsureRole, SyncPermissionRoles } from "./discord/Permissions.ts";
import { StartReminders } from "./discord/Reminders.ts";
import { StartVoiceRooms } from "./discord/VoiceRooms.ts";
import { StartAccountLinks } from "./game/AccountLinks.ts";
import { StartKafkaAcks } from "./game/Acks.ts";
import { StartGameAlerts } from "./game/GameAlerts.ts";
import { StartGameChannel } from "./game/GameChannel.ts";
import { StartWatchers } from "./game/Publish.ts";
import { RespondToMessage } from "./responses/MessageResponder.ts";
import { SeedBuiltinRules } from "./responses/PhraseResponses.ts";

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
			void LogEvent("Startup failed", LogColor.Failed, [`**${name}** did not start; check the bot logs.`]);
		}
	};
	start("log", () => StartLog(client)); // first: LogEvent posts nothing until it has run
	start("message log", () => StartMessageLog(client));
	start("watchers", () => StartWatchers(client));
	start("game channel", StartGameChannel);
	start("Kafka acks", StartKafkaAcks);
	start("account links", StartAccountLinks);
	start("game alerts", StartGameAlerts);
	start("reminders", () => StartReminders(client));
	start("build notifications", () => StartBuildNotifications(client));
	start("honeypot", () => StartHoneypot(client));
	start("voice rooms", () => StartVoiceRooms(client));
	start("phrase rules", SeedBuiltinRules);

	// old implementations registered per-guild; everything is global now
	await Promise.all(c.guilds.cache.map((g) => (g.id === Config.discord.guildId ? g.commands.set([]) : leave(g))));
	await c.application.commands.set(Commands.map((command) => command.data.toJSON()));

	const guild = c.guilds.cache.get(Config.discord.guildId);
	if (guild) {
		// before the permission sync: a deny for a role that doesn't exist yet is silently skipped
		for (const command of Commands) {
			if (command.hiddenFromRole) await EnsureRole(guild, command.hiddenFromRole);
		}

		const roleForBit = await SyncPermissionRoles(guild);
		await SyncCommandPermissions(guild, Commands, roleForBit);
	}
});

async function leave(guild: Guild): Promise<void> {
	await guild.leave().catch(() => {});
	await LogEvent("Left a server", LogColor.System, [
		`**${guild.name}** (${guild.id}) — the bot only stays in its own server.`,
	]);
}

client.on(Events.GuildCreate, async (guild) => {
	if (guild.id !== Config.discord.guildId) await leave(guild);
});

client.on(Events.InteractionCreate, RunCommand);
client.on(Events.MessageCreate, RespondToMessage);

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

await client.login(Env("DISCORD_TOKEN"));
