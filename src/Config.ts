/** Bun loads .env automatically. */
export function env(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`Missing required env var: ${name}`);
	return value;
}

export const Config = {
	// game servers

	roblox: {
		universeId: "10112329226",
		placeId: "86822363308738",
	},
	// a publish arrives as a game.publish event from npm run publish, and is also seen by the Roblox poll
	publish: {
		pollMs: 60_000, // for the Roblox place poll and the GitHub changelog poll
		graceMs: 30_000, // the poll waits this long for the event before acting on its own
		matchMs: 5 * 60 * 1000, // a poll detection this close to an event is the same publish
	},
	// auto-restart of live servers after a new update is announced
	restart: {
		warnMs: 60 * 1000, // warn players in-game, then restart outdated servers this long afterward
	},
	github: {
		owner: "FtRookie",
		repo: "overengineered",
		filePath: "src/client/UpdateLogs.ts",
		armWindowMs: 2 * 60 * 60 * 1000, // how long after a publish an unposted changelog entry may still be announced
	},
	// inbound acknowledgements from live game servers. The client hits bot.ftrookie.com on 443; a Cloudflare
	// Origin Rule rewrites the port to nginx's 4434, which terminates TLS and reverse-proxies to the port below.
	ack: {
		hostname: "127.0.0.1", // loopback only, so Bun is never internet-facing and needs no firewall rule
		port: 1368, // arbitrary as long as nginx points here and nothing else on the box uses it (1367 is dbrelay's)
		path: "/ack", // acks go to `${path}/<commandId>`, leaving /command and friends free to split out later
		maxBodyBytes: 4 * 1024 * 1024, // bounds the resource, not the server count; sized for gzipped /builds uploads
	},
	// /builds: a server's blocks arrive as gzipped POSTs to `${ack.path}/<id>/builds` (see BuildUploads.ts)
	builds: {
		uploadWaitMs: 15_000, // after the acknowledgement window, how long to wait for every post of the servers that said yes
		maxInflatedBytes: 16 * 1024 * 1024, // per post; the game sends 2,000 blocks a post, well under 1 MB of JSON
		maxServers: 10, // uploads kept per command, and so pages per reply
	},
	probe: {
		windowMs: 3000, // push is ~1s and acks return over HTTP, so a few seconds covers a healthy server
	},
	// the database server (overengineered-database-selfhost), same box; its bot API needs BACKEND_TOKEN
	backend: {
		baseUrl: "http://127.0.0.1:1367/overengineered",
		timeoutMs: 10_000,
	},
	// the Kafka client (oe-bun-kafka-client), same box; its bot role needs KAFKA_TOKEN, and without one it is skipped
	kafka: {
		baseUrl: "http://127.0.0.1:1369",
		timeoutMs: 5_000,
		reconnectMs: 5_000, // also the wait between read-back attempts
		readBackAttempts: 3,
		catchUpMarginMs: 15_000, // game events are sent in 10s batches, so they can carry an `at` that far back
	},
	// high-severity game events posted to the /log channel, read from Kafka (see GameAlerts.ts)
	alerts: {
		// game.block_content.loud: the game already reports only sounds held loud for over a second
		loudMinVolume: 0.1, // a speaker turned down this far is not loud to anyone, whatever the sound
		loudPerPlayer: 3, // posts per player per window, so one player cycling sounds cannot flood the channel
		loudWindowMs: 10 * 60 * 1000,
		// game.server_stats, sent every 60s per server: a server is in trouble past any of these
		slowSeconds: 5, // seconds of the last minute spent in server frames under 20 fps; a short burst stays under it
		memoryMb: 5000, // Roblox stops a server that runs out of memory, a little above 6 GB
		minUptimeMinutes: 3, // a server's first minutes are slow on any server
		remindMs: 30 * 60 * 1000, // a server still in trouble is posted again this often
		forgetMs: 5 * 60 * 1000, // a server with no stats this long has shut down; its state is dropped
		// the most severe cases also ping this Discord user: the database down, an urgent anticheat event, and a
		// server whose performance stays low for escalateMs
		pingUserId: "484529511468236802",
		pingCooldownMs: 10 * 60 * 1000, // per case, so a burst still posts every event but pings once
		escalateMs: 10 * 60 * 1000, // ten straight minutes of stats in trouble, not one bad report
		// game.anticheat kinds that ping: an admin command run by a non-admin (auto-banned), or a tampered client
		urgentAnticheat: ["admin_remote", "integrity"],
		// game.server_stats `databaseUp` is each server's own view; down needs half the servers heard from lately
		databaseFreshMs: 150 * 1000,
	},

	// the Discord guild

	discord: {
		guildId: "1504937260590829679", // the only guild the bot stays in; automatically leaves others
		testMode: false, // posts to testChannelId and renders the mention without notifying anyone
		channelId: "1504938210336178357",
		testChannelId: "1504994514719342743",
		buildChannelId: "1504944049298346024", // GitHub build/check webhook posts here; the bot prunes the successes
		githubWebhookId: "1504944971311091783", // author id of that webhook, so only its posts are ever deleted
		pingRoleId: "1504937731745386496",
	},
	honeypot: {
		channelId: "1553379835756421160", // the trap channel
		banMs: 15 * 60 * 1000, // posting in the trap channel bans for this long, then the bot unbans
		deleteMessageSeconds: 15 * 60, // and wipes this much of their recent history, every channel
	},
	// joining this voice channel creates one for that member and moves them in (see VoiceRooms.ts)
	voiceHub: {
		channelId: "1575111150276837506",
	},
	// One-time setup so the bot can set per-role command visibility itself, instead of by hand in Server
	// Settings → Integrations. That edit needs a *user* access token — a bot token is rejected — so
	// `bun run authorize` runs the consent flow once and stores the refresh token in oauth.json (0600, kept
	// out of data.db), which the bot rotates on startup. Needs DISCORD_CLIENT_ID/DISCORD_CLIENT_SECRET and
	// the redirect URI registered in the portal. DISCORD_REFRESH_TOKEN seeds a deploy that carries no file.
	oauth: {
		redirectUri: "http://127.0.0.1:53134/callback",
		scope: "applications.commands.permissions.update",
	},

	// auto-replies and user tools

	mention: {
		rate: 3, // game-link replies per minute before the user is timed out
	},
	phrase: {
		timeoutMs: 5 * 60 * 1000, // timeout length for exceeding a per-minute rate (@-mention or phrase-response)
	},
	pixel: {
		targetSize: 256, // output edge length the source grid is nearest-neighbor upscaled toward
		windowMs: 60 * 1000, // per-user cooldown
		maxVisible: 1, // renders per window: fewer when posted publicly, more when kept ephemeral
		maxEphemeral: 5,
		maxUploadBytes: 8 * 1024 * 1024, // /pixerialize: bounds download and decode work
		maxSourcePixels: 4096 * 4096, // /pixerialize: guards decode memory
	},
	lookup: {
		windowMs: 60 * 1000, // rolling window for per-user lookup rate limiting
		maxLookups: 5, // per window; the owner is exempt
	},
	// Cloudflare WARP in local-proxy mode (`warp-cli mode proxy`). Fetches of user-supplied links go through it,
	// so an IP-grabber link logs a Cloudflare address, not the host's. Fails closed: no WARP, no fetch.
	warp: {
		host: "127.0.0.1",
		port: 40000, // must match `warp-cli proxy port`
	},
};
