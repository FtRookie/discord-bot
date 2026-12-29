# discord-bot

A small, single-purpose Discord bot for one private server. It watches a Roblox
game and a GitHub changelog file, and posts a formatted announcement when the
game is updated — plus a handful of slash commands and chat reactions.

It's **not meant to be reused as-is** (it's wired to one specific server, game,
and repo), but it's public as a reference for anyone building a lean Discord bot
on Bun.

## What it does

- **Update announcer** — a game publish *arms* the bot; while armed, it posts an
  announcement built from the newest entry in a watched changelog file on
  GitHub, with a spoilered role ping, and warns then restarts outdated servers. `npm run publish` reports
  each deploy to Kafka (`game.publish`), where `--no-announce` / `--no-restart` skip either part and
  `--message "text"` replaces the in-game warning, "A new update is live!"; a publish that skips the script
  (Studio's File > Publish) is caught by polling Roblox and gets both, with the usual warning.
- **Slash commands**
  - `/render` — render a hex string as a pixel-grid PNG
  - `/pixerialize` — the inverse: downscale an image back to a hex string
  - `/ban` · `/unban` · `/banlog` — Roblox moderation via the Open Cloud API
  - `/fling` — throw a player into the air on whichever server they are on, at a chosen speed
  - `!verbal` (as a reply) · `/verbal` — a verbal warning; `!warn @member reason` (or as a reply) · `/warn` — a warning
  - `!mute @member 1h reason` (or `!mute 1h reason` as a reply) · `/mute` — time a member out, at most 28 days
  - `!warns @member` (or as a reply) · `/warns` — list a member's record; `!unwarn 12 [why]` · `/unwarn` — remove case #12
  - Every entry has a case number and expires after 30 days. Active verbals and warns are strikes: the 2nd to 5th mute for 30m, 5h, 24h and 7d, the 6th bans permanently (`Config.warns.muteStepsMs`). A `!` command's message is deleted once the bot answers
  - `/ban-preset` — a ban with a set length and shown reason: Lagging Servers (1 day, soft), Harassment (1 day, soft), Inappropriate Builds (3 days); `comment` is kept privately with the reason
  - `/lookup` — pick a Discord member or type a Roblox username/ID: shows the Roblox name and ID, and for staff the account links made with `/verify` (up to 10 Roblox accounts per member)
  - `/joinhistory` — when a player is on: minutes online by hour of day and their recent sessions, from the
    game's join/leave events (kept in the bot's database; Kafka holds only the last 30 days)
  - `/kafka subscribe|unsubscribe #channel topic` — post every message of a game Kafka topic (reports, bans, chat,
    errors, …) to a channel as it arrives. A forum channel gets one post per game server, titled with its jobId and [public|private|reserved], and
    locked when the server shuts down. Bug reports and surveys, in any forum, and every topic in a forum set to the gallery layout, instead get a post per message, never closed, tagged
    with its severity, star rating and device, as suits bug reports and surveys; subscribing one also posts what
    Kafka still holds (30 days), and a restart catches up on what arrived while the bot was down
  - `/log #channel` — post honeypot bans, deleted/edited messages, every command run (except /reminder and /verify), timeouts, game rollouts and other bot actions there; run it on the same channel again to stop
  - `/reaction add|remove|list` — manage keyword→emoji auto-reactions
- **Honeypot** — anyone who posts in the trap channel (`Config.honeypot.channelId`) is banned for 15
  minutes and their last 15 minutes of messages are wiped, to catch compromised accounts. Staff are exempt.
  Needs Ban Members.
- **Media-only channel** — a message in `Config.discord.mediaOnlyChannelId` without an image or video attached
  is deleted, with a reply pointing to threads that removes itself after 10 seconds. Needs Manage Messages there.
- **Voice hub** — joining the hub voice channel (`Config.voiceHub.channelId`) creates a voice channel for that
  person and moves them in; they can rename it, set a limit and move people. It's deleted once everyone
  leaves. Needs Manage Channels and Move Members.
- **Chat responses** — keyword reactions, and a game link when the bot is
  @-mentioned (with an anti-spam timeout).

## Stack

- [Bun](https://bun.sh) — runtime; runs the TypeScript directly, no build step
- [discord.js](https://discord.js.org)
- [jimp](https://github.com/jimp-dev/jimp) — image decoding for `/pixerialize`
- [Biome](https://biomejs.dev) — formatting + linting

Deliberately dependency-light and wrapper-free — e.g. the PNG encoder in
`src/util/Image.ts` is hand-rolled on `node:zlib`.

## Layout

```
src/
  index.ts       entry: client, startup, event registration
  Config.ts      non-secret config (channel/guild/game IDs, poll intervals)
  command/       slash commands — Command.ts base, Dispatch.ts, commands/moderation/, commands/tools/
  game/          game servers: Open Cloud, Roblox users, Kafka, command channel and acks, database grants,
                 alerts, publish detection, restart rollout
    builds/      /builds uploads and renderer
  discord/       guild features: log channel, message and command logs, changelog, permissions, honeypot,
                 voice rooms, reminders, pagination
  responses/     keyword and phrase auto-replies, MessageResponder.ts
  util/          database, rate limits, errors, time, string matching, word filter, images, rich text, WARP proxy
```

## Running it

```sh
bun install
cp .env.example .env   # then fill in the secrets
bun start
```

Required environment variables (see [.env.example](.env.example)):

| Variable             | Purpose                                                          |
| -------------------- | ---------------------------------------------------------------- |
| `DISCORD_TOKEN`      | Discord bot token                                                  |
| `ROBLOX_API_KEY`     | Roblox Open Cloud API key (moderation, messaging, restarts)        |
| `GITHUB_TOKEN`       | GitHub token for polling the changelog file                        |
| `GAME_SHARED_SECRET` | Authenticates game servers acknowledging commands — see below      |
| `BACKEND_TOKEN`      | Bearer for the database's bot API (block grants); equals its `BOT_TOKEN` |
| `KAFKA_TOKEN`        | Optional. Bearer for the Kafka client; equals its `BOT_TOKEN`. Blank keeps the bot on MessagingService and `/ack` alone |

**`GAME_SHARED_SECRET` must match the game's `BOTTOKEN`.** The game reads its copy from Roblox's
`ConfigService`; the two are compared on every `POST /ack/:id`. If they differ, or the game's is unset, the
bot logs a permanent shortfall for every command with nothing explaining why — commands still execute in
game, they just never report back. See [GAME_INTEGRATION.md](GAME_INTEGRATION.md).

> Under systemd the secrets live in `/etc/discord-bot.env` (root-owned `0600`) and are injected via
> `EnvironmentFile=`, **not** in a `.env` beside the code — see [discord-bot.service](discord-bot.service).
> Keep only one source of truth: bun auto-loads a `.env` from the working directory if one exists.

## Scripts

| Command             | Does                                                       |
| ------------------- | ---------------------------------------------------------- |
| `bun start`         | Run the bot                                                |
| `bun run build`     | Full check: typecheck + Biome + bundle-resolve (no output) |
| `bun run format`    | Apply Biome formatting                                     |
| `bun run check`     | Biome lint + format check                                  |
| `bun run typecheck` | `tsc --noEmit`                                             |

## Deployment

Runs on Linux under systemd ([discord-bot.service](discord-bot.service)). A
self-hosted GitHub Actions runner pulls, installs, runs `bun run build`, and
restarts the service on every push to `main`.

### Cloudflare WARP (required for `/pixerialize url:`)

`/pixerialize` downloads whatever link a user gives it, so an IP-grabber link would otherwise log the
server's home address. Those downloads go through WARP's local proxy instead (as an HTTP proxy), so the link's owner sees
a Cloudflare address. Only those downloads use it: Discord, Roblox and GitHub traffic goes out directly, and
the inbound ack server is unaffected. It fails closed: if WARP is down, `/pixerialize` errors (and logs
`WarpUnavailable`) rather than fetching from the home IP.

Install `cloudflare-warp` from [pkg.cloudflareclient.com](https://pkg.cloudflareclient.com/), then:

```sh
warp-cli registration new
warp-cli mode proxy          # proxy only, so the rest of the box's routing is untouched
warp-cli proxy port 40000    # must match Config.warp.port
warp-cli connect
curl -x http://127.0.0.1:40000 https://www.cloudflare.com/cdn-cgi/trace   # expect warp=on
curl -x http://127.0.0.1:40000 http://127.0.0.1/                          # expect 502: WARP refuses private targets
```

## License

[Apache-2.0](LICENSE)
