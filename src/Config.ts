/** Bun loads .env automatically. */
export function env(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`Missing required env var: ${name}`);
	return value;
}

export const Config = {
	roblox: {
		universeId: "10112329226",
		placeId: "86822363308738",
	},
	// a publish arrives both as a game.publish event from npm run publish and through the Roblox poll
	publish: {
		pollMs: 60_000, // for the Roblox place poll and the GitHub changelog poll
		graceMs: 30_000, // the poll waits this long for the event before acting on its own
		matchMs: 5 * 60 * 1000, // a poll detection this close to an event is the same publish
	},
	restart: {
		warnMs: 60 * 1000, // warn players in-game, then restart outdated servers this long afterward
	},
	github: {
		owner: "FtRookie",
		repo: "overengineered",
		filePath: "src/client/UpdateLogs.ts",
		armWindowMs: 2 * 60 * 60 * 1000, // how long after a publish an unposted changelog entry may still be announced
	},
	// the client hits bot.ftrookie.com:443; a Cloudflare Origin Rule rewrites the port to nginx's 4434, which
	// terminates TLS and reverse-proxies to the port below
	ack: {
		hostname: "127.0.0.1", // loopback only, so Bun is never internet-facing and needs no firewall rule
		port: 1368, // arbitrary as long as nginx points here and nothing else on the box uses it (1367 is dbrelay's)
		path: "/ack", // acks go to `${path}/<commandId>`, leaving /command and friends free to split out later
		maxBodyBytes: 4 * 1024 * 1024, // bounds the resource, not the server count; sized for gzipped /builds uploads
	},
	// a server's blocks arrive as gzipped POSTs to `${ack.path}/<id>/builds`
	builds: {
		uploadWaitMs: 15_000, // after the acknowledgement window, how long to wait for every post of the servers that said yes
		maxInflatedBytes: 16 * 1024 * 1024, // per post; the game sends 1,500 blocks a post, well under 1 MB of JSON
		maxServers: 10, // uploads kept per command, and so pages per reply
	},
	probe: {
		windowMs: 3000, // push is ~1s and acks return over HTTP, so a few seconds covers a healthy server
	},
	// overengineered-database-selfhost, on another server and on this box; its bot API needs BACKEND_TOKEN
	backend: {
		// the main one, then its backup. A save or slot list is read from the first that has it. Bans, block limits and
		// storage grants count where the game reads them, which is the main one. Both take the same BACKEND_TOKEN
		urls: ["https://oe.butterco.ru:1367/overengineered", "http://127.0.0.1:1367/overengineered"] as const,
		timeoutMs: 10_000,
	},
	// oe-bun-kafka-client on the same box; its bot role needs KAFKA_TOKEN, and without one Kafka is skipped
	kafka: {
		baseUrl: "http://127.0.0.1:1369",
		timeoutMs: 5_000,
		reconnectMs: 5_000, // also the wait between read-back attempts
		readBackAttempts: 3,
		catchUpMarginMs: 15_000, // game events are sent in 10s batches, so they can carry an `at` that far back
		retentionMs: 30 * 24 * 60 * 60 * 1000, // the Kafka client's retentionDays
		readPage: 1000, // the most messages the client returns for one read
	},
	alerts: {
		// game.block_content.loud: the game already reports only sounds held loud for over a second
		loudMinVolume: 0.1, // a speaker turned down this far is not loud to anyone, whatever the sound
		loudPerPlayer: 3, // posts per player per window, so one player cycling sounds cannot flood the channel
		loudWindowMs: 10 * 60 * 1000,
		// game.heavy_effects: the game sends a player's TNT or particles once past its own limit, at most once a minute
		heavyPerPlayer: 6, // posts per player and kind per window
		heavyWindowMs: 10 * 60 * 1000,
		// a player's TNT report that makes this many in the window posts and pings, past heavyPerPlayer too
		massTnt: { reports: 5, windowMs: 5 * 60 * 1000 },
		// game.server_stats, sent every 60s per server: a server is in trouble past any of these
		slowSeconds: 5, // seconds of the last minute spent in server frames under 20 fps; a short burst stays under it
		memoryMb: 5000, // Roblox stops a server that runs out of memory, a little above 6 GB
		minUptimeMinutes: 3, // a server's first minutes are slow on any server
		remindMs: 30 * 60 * 1000, // a server still in trouble is posted again this often
		forgetMs: 5 * 60 * 1000, // a server with no stats this long has shut down; its state is dropped
		// pinged for the database down, an anticheat kind in pingAnticheat, performance low for escalateMs, a lag machine,
		// repeated mass TNT and every player report. Those alerts, and lag rides, skip private servers
		pingUserId: "484529511468236802",
		alsoPingUserId: "615709901292830720", // pinged as well for a confident lag machine and a player report
		pingCooldownMs: 10 * 60 * 1000, // per case, so a burst still posts every event but pings once
		escalateMs: 10 * 60 * 1000, // ten straight minutes of stats in trouble, not one bad report
		// game.anticheat kinds posted: an admin command run by a non-admin (auto-banned), or a client kicked by the integrity check
		urgentAnticheat: ["admin_remote", "integrity"],
		// of those, the kinds that ping; integrity check-in kicks have too many false positives to ping for
		pingAnticheat: ["admin_remote"],
		// game.server_stats `databaseUp` is each server's own view; down needs half the servers heard from lately
		databaseFreshMs: 150 * 1000,
		// a server entering trouble has its builds scored, by the game (LagScore.ts, each block's lagWeight): the heaviest
		// kind's count × weight, over the kinds present. The game flags a ride at its own LagScore.flagAt, also 50
		lagMachine: {
			// on 2026-12-08 every confirmed lag machine scored 95 or more, and 576 normal saves 40 or less
			minScore: 50,
			confidentScore: 95, // pings alsoPingUserId as well
		},
	},

	discord: {
		guildId: "1504937260590829679", // the only guild the bot stays in; automatically leaves others
		testMode: false, // posts to testChannelId and renders the mention without notifying anyone
		channelId: "1504938210336178357",
		testChannelId: "1504994514719342743",
		buildChannelId: "1504944049298346024", // GitHub build/check webhook posts here; the bot prunes the successes
		githubWebhookId: "1504944971311091783", // author id of that webhook, so only its posts are ever deleted
		pingRoleId: "1504937731745386496",
		donatorRoleId: "1536096636521025656", // given to a member linked to a Roblox account that has donated in game
		mediaOnlyChannelId: "1553355681661460480", // a member's message here without an image or video attached is deleted
	},
	honeypot: {
		channelId: "1553379835756421160",
		banMs: 15 * 60 * 1000, // posting in the trap channel bans for this long, then the bot unbans
		deleteMessageSeconds: 15 * 60, // and wipes this much of their recent history, every channel
	},
	// joining this voice channel creates one for that member and moves them in
	voiceHub: {
		channelId: "1575111150276837506",
	},
	// editing command permissions needs a user token, not a bot token: `bun run authorize` stores a refresh token in
	// oauth.json; redirectUri must be registered in the portal; DISCORD_REFRESH_TOKEN seeds a deploy without the file
	oauth: {
		redirectUri: "http://127.0.0.1:53134/callback",
		scope: "applications.commands.permissions.update",
	},

	mention: {
		rate: 3, // game-link replies per minute before the user is timed out
	},
	phrase: {
		timeoutMs: 5 * 60 * 1000, // timeout length for exceeding a per-minute rate (@-mention or phrase-response)
	},
	warns: {
		expiryMs: 30 * 24 * 60 * 60 * 1000, // a verbal, warn or mute drops off the record after this
		// timeouts for active strikes (verbals and warns) 2 to 5; the 1st is only the warning, the one after these bans
		muteStepsMs: [30 * 60 * 1000, 5 * 60 * 60 * 1000, 24 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000],
	},
	pixel: {
		targetSize: 256, // output edge length the source grid is nearest-neighbor upscaled toward
		windowMs: 60 * 1000, // per-user cooldown
		maxVisible: 1, // renders per window: fewer when posted publicly, more when kept ephemeral
		maxEphemeral: 5,
		maxUploadBytes: 8 * 1024 * 1024, // bounds download and decode work
		maxSourcePixels: 4096 * 4096, // bounds decode memory
	},
	lookup: {
		windowMs: 60 * 1000,
		maxLookups: 5, // per window; the owner is exempt
	},
	detect: {
		banSyncMs: 10 * 60 * 1000, // /detect re-reads the ban list from Open Cloud when its copy is older than this
		maxBanPages: 200, // 100 bans a page
		handoffMs: 5 * 60 * 1000, // one account leaving and the other joining this close together is a handoff
		afterBanMs: 3 * 24 * 60 * 60 * 1000, // first seen this soon after a ban counts as showing up after it
		youngAccountDays: 30,
		trusted: [238427763] as number[], // Roblox accounts /detect never suspects: FtRookie
	},
	// Cloudflare WARP in local-proxy mode (`warp-cli mode proxy`), so an IP-grabber link logs a Cloudflare address
	warp: {
		host: "127.0.0.1",
		port: 40000, // must match `warp-cli proxy port`
	},
};
