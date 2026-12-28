# Game ↔ Bot Integration

How the Discord bot, the Roblox game, and the database backend talk to each other — the constraints that
shaped it, the contract, and the alternatives that were considered and rejected.

Companion doc: `docs/GAME_INTEGRATION.md` in the `overengineered` repo. The theory is shared, the code map differs.

---

## 1. The shape

Three nodes, six directed channels:

| Channel | Transport | Status |
|---|---|---|
| **Bot → Game** | Open Cloud `publishMessage` → MessagingService | ✅ built (commands) |
| **Game → Bot** | game's outbound HTTP → Cloudflare → nginx → Elysia | ✅ built (acknowledgements) |
| **Game → Backend** | game's outbound HTTP | ✅ pre-existing (saves) |
| **Backend → Game** | game reads `/player/:id/pending` | ✅ built (on join, and on `refreshPlayer`) |
| **Bot → Backend** | HTTP over loopback (`Backend.ts`) | ✅ built (block grants) |
| Backend → Bot | HTTP, or bot polls | ⬜ not built |
| **Bot ↔ Kafka client** | HTTP + WebSocket over loopback (`Kafka.ts`) | ✅ built, optional (`KAFKA_TOKEN`): commands to `bot.command`, acknowledgements from `game.command_execution` |

The Kafka client ([oe-bun-kafka-client](https://github.com/samlovebutter/oe-bun-kafka-client)) is the only
process that talks to Kafka. With `KAFKA_TOKEN` set, every command is published there **as well as** pushed
over MessagingService, and acknowledgements arrive over its WebSocket **as well as** on `POST /ack/:id`. Both
paths feed the same `pending` store keyed by jobId, so an answer arriving twice counts once. Kafka is where
servers poll for commands; the push stays as the fallback for a server that cannot reach the client.

### The constraint everything follows from

**A Roblox game server has no inbound HTTP.** It can only make outbound requests, or receive via
MessagingService. The bot and the backend are ordinary HTTP servers and can be called at any time.

So the six channels collapse into three mechanism classes:

- **Into the game** — MessagingService push, or the game polling. No other option exists.
- **Out of the game** — plain outbound HTTP. Trivial.
- **Between bot and backend** — HTTP either way.

There is no unicast: **`publishMessage` reaches every subscriber of a topic**, never one chosen server.
Open Cloud is publish-only — there is no way to *subscribe* to a topic from outside Roblox, which is why the
return path is HTTP rather than symmetric messaging.

---

## 2. Transport: Game → Bot

```
game server ──HTTPS──► Cloudflare ──HTTPS──► nginx :4434 ──HTTP──► Bun 127.0.0.1:1368
              (Full strict)   │ origin rule    │ SNI: bot.ftrookie.com     Elysia
                              │ port → 4434    │ Cloudflare origin cert
```

Layered so each control does one job:

| Layer | Role |
|---|---|
| Cloudflare (Full strict) | public TLS, DDoS, hides the origin |
| ufw (4434 ← Cloudflare ranges only) | origin unreachable except through the edge |
| nginx (`sites-enabled/bot.ftrookie.com.conf`) | TLS termination, SNI vhost routing, reverse proxy |
| Bun bound to `127.0.0.1` | never internet-facing, even if the firewall lapsed |
| `Authorization: Bearer` | constant-time compare against `GAME_SHARED_SECRET` |
| Elysia schema | rejects malformed payloads at the boundary |

Secrets live in `/etc/discord-bot.env` (root-owned `0600`), injected by systemd's `EnvironmentFile=` before it
drops to `User=ftrookie` — the process never needs read access to the file, and nothing sensitive sits in the
deploy directory where `git pull` could touch it.

**Ack-only by design.** The endpoint accepts acknowledgements and nothing else. If the secret leaks, the worst
outcome is a forged acknowledgement — never a triggerable action. Keep it that way. The one other thing it
accepts is data, not an action: `POST /ack/<id>/builds`, a server's blocks for an open `builds` command,
so a leaked secret can at most put a wrong picture in a `/builds` reply already in flight.

Known gap: ufw allows Cloudflare's **IPv4** ranges on 4434 but not IPv6. Fine while the origin has no AAAA
record; add the v6 ranges before adding one.

---

## 3. The contract

### Command (bot → game, `COMMAND` topic)

These commands exist today, all issued from this repo (plus `grantAchievement`, sent by `/verify`, `/verify-member` and `/grant-achievement`):

```jsonc
{ "id": "<uuid>", "name": "restart",       "issuedAt": 1784850639123, "args": { "ttl": 60, "text": "…" } }
{ "id": "<uuid>", "name": "announce",      "issuedAt": 1784850639123, "args": { "text": "…", "display": "both", "ttl": 60 } }
{ "id": "<uuid>", "name": "say",           "issuedAt": 1784850639123, "args": { "name": "…", "text": "…" }, "targetJobId": "…" }
{ "id": "<uuid>", "name": "ping",          "issuedAt": 1784850639123 }
{ "id": "<uuid>", "name": "kick",          "issuedAt": 1784850639123, "args": { "userId": 123, "reason": "…" } }
{ "id": "<uuid>", "name": "fling",         "issuedAt": 1784850639123, "args": { "userId": 123, "speed": 150 } }
{ "id": "<uuid>", "name": "refreshPlayer", "issuedAt": 1784850639123, "args": { "userId": 123 } }
{ "id": "<uuid>", "name": "builds",        "issuedAt": 1784850639123, "args": { "userId": 123 } }
{ "id": "<uuid>", "name": "savedBuilds",   "issuedAt": 1784850639123, "args": { "userId": 123 }, "targetJobId": "…" }
```

`say` (`@chat text` in a server's Kafka forum post, staff only) shows `[name]: text` in that server's chat. Like
`/announce`, the bot screens both for blocked words and the game shows them without Roblox's filter, which needs
the author on that server. `Success` answers with the line as shown, cut to 32 and 200 characters. A server that answers `Unsupported` or `Fail`
(a version from before `say`, or from before it dropped the filter) is sent `announce` with `[name]: text` and
`display: "chat"` and `ttl: 0` instead, targeted at it alone: `/announce` to that server, in chat, not replayed.

`builds` (`/builds`) asks for a picture of what is built. Roblox cannot render on a server, so the server
answers `Success` like any command (over Kafka and `/ack`), then POSTs its blocks, gzipped, to
`/ack/<id>/builds?jobId=…&part=…&of=…`: `{ plots: [{ ownerId, origin, blocks }], truncated }`. `origin` is the
plot's BuildingArea pivot as `CFrame:GetComponents()`, and each block is a save's block
(`BlocksSerializer.objectToJson`) cut to `id`, `loc`, `scl`, `col`, `mat` and `config.color` (a texture block's
`assetid`, `stretch`, `transparency` and `singleFace` too), at most 20,000 per server. The blocks go 1,500 to a post so no request nears the 1024 KB at which Roblox is reported to refuse a
body (DevForum, for `PostAsync`; the docs give no figure); a plot spread over posts is named in each, with every
field it has, so it ends one post and opens the next. The bot joins only that: a post's first plot onto the
previous post's last, when `ownerId`, `slot` and `origin` all match. That half skips Kafka because topics are schema-checked with 2000-character
strings, far short of a build. With `userId`, only that player's plot is sent, and a server without it answers
`Nothing`. The bot waits up to `builds.uploadWaitMs` past the acknowledgement window for every post of each
server that said yes. Each player's plot is a page of its own, rendered when it is first shown or is next
(`BuildRender.ts`, on a worker thread), with texture blocks' pictures fetched beforehand from Roblox's thumbnails
API (`AssetImages.ts`).

When `/builds` names a player and every server that answered says `Nothing`, the bot sends `savedBuilds`
(`args: { userId }`) to one of those servers. It answers `Success` and uploads the same way, with one plot per
saved slot: "Last exit" and "Last run", each carrying `slot` (its name) and an identity `origin`. A slot with
no blocks carries `error` instead: `"empty"`, or why the save store could not be read. The bot shows each slot
as a page. Game builds before the split kept every field sent `slot` and `error` in no post, so the bot shows
their slots unnamed.

#### Build pictures: the baked assets

`BuildRender.ts` rebuilds each block from the game's own block models, so it reads `assets/builds/`, baked by
`bun run scripts/bake-build-assets.ts <export dir> <game repo>`. A block added to the game after the last bake
is listed under the picture as not drawn; re-bake to pick it up. The export dir holds:

- `models.json`: every model under `ReplicatedStorage.Assets.BlocksModels`, part by part (pivot-relative CFrame,
  size, colour, material, transparency, the STATIC_COLOR / STATIC_MATERIAL / TRANSPARENT_MATERIAL tags, mesh id,
  decals and textures). The models exist only at runtime, so this comes from a running Studio.
- `unions.json`: every union under `game/Assets`, keyed `name|size` with sizes to 2 decimals, flattened by Lune into
  the parts it was made from (positive and negative), read from `ChildData2`, or from the uploaded
  PartOperationAsset its `Content` names.
- `plot.json`: the map parts under one plot, relative to its BuildingArea.
- `meshes/<id>.mesh` and `textures/<id>.png`: every mesh, decal, texture and material-picker texture those name,
  downloaded through Open Cloud.

`refreshPlayer` follows a write to the database (`/blocks`, `/storage`, `/ban`, `/unban`): the server holding that player pulls the
database's pending changes for them and applies them, rather than waiting for their next join. It is
broadcast and nothing waits on its acknowledgements.

- `id` — `crypto.randomUUID()`; the bot is the sole issuer, so uniqueness needs no coordination.
- `issuedAt` — **bot-stamped**, so the game's poll watermark never compares clocks across machines.
- `args` — **nested, not flat.** Per-command payload; each game-side handler narrows its own.
- `targetJobId` *(optional, envelope level)* — set it to scope a command to one server; every other answers
  `Nothing`. Absent = broadcast. `createCommand(name, args, targetJobId)`; `undefined` is dropped by
  `JSON.stringify`, so an untargeted command carries no such field.
- The game answers an unknown `name` with **`Unsupported`** (not silence) — mid-rollout, old servers receive
  commands this bot has just learned to send. Adding a command is backward-safe, and the bot can still tell a
  stale server from an unreachable one.
- Payload must stay under **1 KiB** (`publishMessage` enforces it, measured in *bytes* — an em-dash is 3).

`ttl` means the same in both: **how long the game keeps replaying the message to players who join late.** It
carries no implication of a countdown — the game decides that separately, and only for `restart`. Nothing this
bot sends can make an announcement claim the servers are restarting.

`ping` takes no args and does nothing in game — the **acknowledgement is the entire point**. It exists because
liveness cannot be queried: there is no unicast and no way to subscribe to `SERVERS` from outside Roblox, so
"who is alive" can only be sampled by publishing and listening. Each probe mints a fresh id, so the
acknowledgements it collects are current *by construction* — unlike the `roster` field they carry, which is
peer-attested and expires only after three intervals. Never merge the two into one count.

### Acknowledgement (game → bot, `POST /ack/<commandId>`)

```jsonc
{ "jobId": "…", "outcome": "Success", "response": "Kicked Foo", "kind": "public", "roster": ["jobId", …] }
```

Uniform for **every** command, which is why it needs no discriminated union while the command does. This is
the **only** side with a runtime schema, because it is the only place bytes from outside cross into the bot.
`kind` (`public | private | reserved`) is optional; `outcome` is required.

### The `outcome` scale

Five values, ordered *executing → no-op*, defined in `src/game/Acks.ts`:

| Outcome | Means | Tier |
|---|---|---|
| `Success` | executed | engaged |
| `Refused` | reached the decision, deliberately declined (policy) | engaged |
| `Fail` | attempted, broke — bad args, exception, or a partial (detail in `response`) | engaged |
| `Nothing` | not applicable — wrong server, no such player, not the target | no-op |
| `Unsupported` | no handler for this name — a stale build | no-op |

`acted(outcome)` is the engaged tier (`≤ Fail`), so aggregation compares rather than matching names — this is
what replaced the old `ack.response === "refused: staff"` string match.

- `targetedVerdict(acks)` collapses a targeted command (kick, targeted announce) to `acted` → `unconfirmed`
  (any `Unsupported`, so absence can't be proven) → `absent` (all `Nothing`) → `silent` (no answers).
- A **broadcast** expects only `Success`/`Unsupported`; a `Nothing` or `Refused` is a contract anomaly the
  bot flags rather than counts.

**A missing acknowledgement is not on this scale** — that's the coverage axis (roster vs acks), resolved by
reissue, never an `outcome`.

Responses are game-authored text and may reach Discord — render them with `allowedMentions: { parse: [] }`.

### Roster (`SERVERS` topic, game-side only)

Servers publish only their own jobId, on boot and every 45s; receivers stamp arrival locally and expire
entries after three intervals. The bot never publishes here — it only consumes the `roster` field of
acknowledgements.

---

## 4. Delivery guarantees

MessagingService is explicitly best-effort. Three mechanisms compensate, in order of cost:

1. **Push** — normal path, ~1s.
2. **Catch-up poll** — the game polls `GET /commands?since=<newest issuedAt it holds>` every 30s. The command
   is appended to the log **before** the push is attempted, so even a total push failure is delivered late
   rather than lost — except a command a moderator is waiting on (`publishAndCollect`): that one is withdrawn
   when no path took it, and the reply says it was not sent. The log is a delivery buffer, not a history: trimmed to 10 minutes.
3. **Reissue** — halfway through the window the bot compares acknowledgements against the union of reported
   rosters and re-pushes **the same envelope** once if short.

Two properties make reissue safe and useful:

- **The game dedupes execution, not acknowledgement** — a repeat id re-sends the cached result, so a reissue
  repairs a *lost acknowledgement* as well as a lost command. That's the more common failure.
- **Exactly one reissue.** A wedged or departed server must never block every future command.

Retries re-push the **same envelope**; minting a fresh id per attempt would make servers treat each retry as a
distinct command and warn players repeatedly.

### Restart survives a bot restart

A scheduled restart is persisted in the bot's database (the `pending-restart` state key) and resumed on boot:

- still within the window → reschedule for the remaining time;
- overdue → **re-warn with a fresh window**, never restart immediately, since players have joined since and
  the original countdown is meaningless to them.

Without this, a deploy mid-window leaves players warned about a restart that silently never happens — and the
publish poll re-seeds on boot, so it would never be re-detected.

---

## 5. Decisions, and what was rejected

| Rejected | Why |
|---|---|
| **One topic for roster + commands** | Violates separation of interests and concentrates rate-limit pressure. |
| **Ring / "check your partner" polling** | No unicast — a targeted ping is still a broadcast, so a ring costs **2N** publishes against **N** for plain self-announce, and needs agreement on ordering, which is the very roster being built. |
| **Gossiping full rosters** | One stale view infects every map and expiry stops working. Also the one place the 1 KiB cap genuinely binds. |
| **Intersection for the head count** | Breaks on *legitimate* asymmetry before any attacker: a server that started seconds ago reports `[self]`, collapsing the denominator to 1. Union over-counts at worst, costing one wasted reissue; under-counting silently skips a live server. |
| **Registering servers from who polls** | Any token holder or malformed jobId would mint phantom servers, inflating the denominator forever. Existence is attested by **peers**; delivery is pulled by the server. The poll is therefore stateless — it records nothing about the caller. |
| **Flat command fields** | Byte savings were ~9 against 1024 — a non-argument. Nested `args` has no collision surface with envelope fields and lets the envelope be parsed without knowing any command. |
| **Deferring the restart when the push fails** | The command is already in the log, so servers execute it via poll regardless — deferring would warn players about a restart that never comes. Proceeding is the consistent choice. |
| **`maxItems` on the roster array** | A cliff, not a slope: crossing it makes *every* acknowledgement 422. Bounded by `maxRequestBodySize` instead — caps the resource without limiting how many servers you may run. |

---

## 6. Where the code lives (this repo)

| File | Role |
|---|---|
| `src/game/Acks.ts` | The ack store, the `Outcome` scale + `acted` / `targetedVerdict`, `knownServers()` union; `recordAck` shared by `/ack` and `startKafkaAcks` (`game.command_execution` over WebSocket) |
| `src/game/GameChannel.ts` | Elysia server: `POST /ack/:id` (token guard, schema), `/ack/:id/builds`, `GET /commands` catch-up |
| `src/game/GameCommands.ts` | Command envelope (incl. `targetJobId`), id minting, the delivery log, `createCommand` / `publishCommand` (MessagingService, plus `bot.command` when `KAFKA_TOKEN` is set) |
| `src/game/Kafka.ts` | Kafka client calls: `kafkaPublish`, `kafkaSubscribe` (WebSocket, reconnect, read-back of what arrived while it was down), `kafkaRead` (one page) |
| `src/game/KafkaFeeds.ts` | `/kafka subscribe`: channel ↔ topic pairs in the `kafka_feeds` table; each message posted as an embed laid out for its topic (`FeedFormats.ts`, JSON for anything else), with player names and image thumbnails looked up per batch, batched per channel every 2 s (10 embeds, 6,000 characters), at most 200 queued |
| `src/game/PlayerSessions.ts` | Kafka `game.join_leave` → the `join_leave` table, caught up page by page on start (30 days the first time); sessions paired from joins and leaves for `/joinhistory` |
| `src/game/OwedVerified.ts` | The `owed_verified` table: players `/verify-member` linked whom no server has granted `VERIFIED`. Their `game.join_leave` join resends `grantAchievement` 5, 15, 30 and 60 s apart until a server answers `Success`, which deletes the row; otherwise it waits for the next join |
| `src/game/Donators.ts` | The `donators` table: each Roblox account `game.donation` has shown donating, read back over Kafka's 30 days at startup. A first donation gives the linked member `Config.discord.donatorRoleId`, and so does linking an account already on it; `/lookup` shows it |
| `src/command/commands/moderation/Servers.ts` | `/servers` → `ping` probe, reporting confirmed-live and peer-attested separately |
| `src/command/commands/moderation/Announce.ts` | `/announce` → `announce` command; `duration`→`ttl`, optional `target` jobId, broadcast vs targeted reply |
| `src/commands/moderation/Kick.ts` | `/kick` → targeted `kick` command; reports the outcome via `targetedVerdict` |
| `src/commands/moderation/Fling.ts` | `/fling` → targeted `fling` command (speed 10–1000 studs/s, default 150, as the admin panel); staff are refused |
| `src/command/commands/moderation/Builds.ts` | `/builds` → `builds` command (optional `target` jobId, `player`), one page per player with a build: their plot pictured, with their block counts |
| `src/game/builds/BuildUploads.ts` | `/ack/:id/builds` uploads: gunzip, validation, joining a server's posts, waiting |
| `src/game/builds/BuildRender.ts`, `BuildRenderWorker.ts` | the software renderer over `assets/builds/`, and the worker thread it runs on |
| `scripts/bake-build-assets.ts` | `assets/builds/` from an export of the game (see "Build pictures") |
| `src/game/GameAlerts.ts` | Kafka `game.block_content.loud`, `game.heavy_effects`, `game.lag_machine`, `game.server_stats`, `game.anticheat` and `game.player_report` → /log channel alerts: loud audio, lots of TNT or particles, and rides the game scored as lag machines (each per-player rate limited); servers with 2 or more players past `Config.alerts` thresholds (on entry, escalated after 10 min, every 30 min while it lasts, and on recovery); the database down across servers; urgent anticheat kinds. Database down, the anticheat kinds in `alerts.pingAnticheat` (not integrity kicks) and escalated performance ping `alerts.pingUserId`, once per case per 10 min; so do a lag machine, which pings `alerts.alsoPingUserId` as well from `alerts.lagMachine.confidentScore` (95), a player's `alerts.massTnt.reports`th TNT report within `alerts.massTnt.windowMs` (5 in 5 min, posted past the per-player cap), and `game.player_report`, posted to the /log channel and pinging both, once per reporter per 10 min. Every pinging alert, and lag rides, skip private servers (`probeServerKind`, which pings the servers for an unknown kind; an unanswered one still alerts) |
| `src/game/Grants.ts` | `/blocks` → per-block limits written to the database (`Backend.ts`), then a `refreshPlayer` broadcast; `/verify` and `/verify-member` → a `grantAchievement` broadcast of `VERIFIED`, which unlocks the Lua Circuit in game; `/verify` links only if a server answers `Success`, so the player must be in game, while `/verify-member` links anyway and leaves it owed (`OwedVerified.ts`); `/ban soft` and `/unban` → the player's `ban` (`{ reason, until?, soft }`, `until` in Unix ms) at `/bot/player/:id/ban`, then `refreshPlayer`. While it lasts, the game's read of the row (`GET /player/:id`) answers 403 `{ errorCode: "playerBanned", reason, until, soft }` instead, and the game kicks before the player's plot is claimed; a private server adds `?private=true`, which a soft ban lets through. An online player is kicked on `refreshPlayer`. The row is served publicly, so only the shown reason goes in it |
| `src/game/SoftBans.ts` | The `soft_ban_log` table: each `/ban soft` and soft `/unban` with its moderator, time, expiry and both reasons, read by `/banlog` beside the Open Cloud logs, which never see a soft ban |
| `src/game/Publish.ts` | Publish detection: `game.publish` from Kafka with its `announce`/`restart` flags and `restartText` warning; the Roblox poll as fallback, deferring to an event within 5 minutes |
| `src/game/Restart.ts` | `restart` command → reissue check → `restartServers()`, plus pending-restart persistence and boot resume |
| `src/discord/Changelog.ts` | The changelog post a publish arms, read from the game repo's update log on GitHub |
| `src/game/OpenCloud.ts` | `publishMessage` (1 KiB byte guard), `restartServers`, moderation via Open Cloud |
| `src/game/RobloxUsers.ts` | Username ↔ user id lookups |
| `src/Config.ts` | `ack` (bind, port, path, body cap), `kafka` (client address, timeouts, read-back margin), `restart` (warn window, state path), `probe` (liveness window) |
| `discord-bot.service` | `EnvironmentFile`, `NoNewPrivileges`, `PrivateTmp` |

Responses on the endpoint: `401` bad token, `422` malformed body, `409` unknown command id (so probing cannot
grow memory), `204` accepted. The builds upload adds `413` (too large once inflated) and `429` (past
`builds.maxServers` uploads for one command).

---

## 7. Not built

- **Group C commands** — player-data operations (wipe, migrate, `updateMeta`) belong on Bot → Backend
  directly; routing them through a live game server is wrong, since the player need not be online. Full bans
  already go through Open Cloud and need no game hop; a soft ban is written to the database, not sent as a command.
- **Retiring the `announcement` topic.** `/announce` is now an `announce` command, but the topic remains in
  use for the game's own admin panel fanout (`adminAnnounce` → peer servers). That is game→game traffic and
  deliberately stays off the command channel: a game-minted command id would be unknown to this bot, so every
  acknowledgement would come back `409`.
- **Any way to exercise this channel from Studio.** The game reads `BOTTOKEN` from `ConfigService`, which has
  no value in Studio, and its `CommandController` returns early under `RunService.IsStudio()` anyway so it
  never joins the production roster. Consequence for this repo: **commands and acknowledgements cannot be
  tested against Studio at all** — the first real exercise is a live server, and `curl` against `/ack/:id` is
  the only pre-flight check available.
- **Backend → Bot**, and the logging/telemetry channel that will route through the database backend.
- **`pending` cleanup** — if the bot dies between `openCommand` and `closeCommand`, that entry leaks. Bounded
  in practice (commands are short-lived, the process restarts clean); a TTL sweep would close it.
