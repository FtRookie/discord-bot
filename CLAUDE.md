# CLAUDE.md

Guidance for Claude Code in this repository. It holds three things:
- rules for every task;
- tripwires, which are silent and costly;
- a map of where detail lives.

The Discord bot for the Roblox game overengineered. It uses Bun and TypeScript, discord.js v14, Elysia for the
inbound `/ack` endpoint, `bun:sqlite` (`data.db`) for state, and Kafka (through the sibling
`oe-bun-kafka-client`) for game events.

## Editing consent

- **Changes with no runtime effect need no sign-off.** Examples are renames, grouping constants, and comment or
  formatting changes. Make them unprompted when they improve the code.
- **Behaviour-changing and major edits need consent.** Ask before acting, and wait for the answer.
- **Inform rather than ask when the edit is small and the risk is low.** Make it, then say plainly what changed
  and why in the same turn.

## Git workflow

- **Never create a branch.** Work on `main`.
- **Don't commit until asked.** Leave the change in the working tree and say what changed.
- **Commit and push only on an explicit go-ahead.** A go-ahead covers the change in front of you, not the next one.
- **Pushing to `main` deploys.** The self-hosted Deploy workflow pulls on the Linux production box, then runs
  `bun install --frozen-lockfile` and `bun run build`, then restarts the service. A failing test blocks the deploy.
- **Commit messages are a terse subject line only**, with no body.

## Verify, don't infer

When a claim is load-bearing, confirm it against the source of truth before acting on it. A plausible inference
is not a citation.

- **Bun and pure code: run it.** A throwaway `bun` script in the scratchpad, or a `bun:test` case, settles a
  semantics question faster than reasoning does.
- **Discord, Roblox and other web APIs: against the docs or a live probe.** Check the documented limit or
  behaviour, or call the endpoint. Say which one the answer rests on.
- **Game-side contracts: read the game.** The game is the sibling `overengineered` repo (`../overengineered`).
  - The block shape: `BlocksSerializer`.
  - A block's config: its file under `src/shared/blocks/blocks/`.
  - What `/builds` uploads: `collectBuilds` in `src/server/CommandController.ts`.
  - Kafka topic schemas: `oe-bun-kafka-client`'s `Topics.ts`.
  - The backend: `overengineered-database-fork`.
  - Wire formats are documented in GAME_INTEGRATION.md. Keep it in step with any change to them.
- **A convention or a helper: grep the codebase.** Follow the nearest existing example.
- **A reason you're about to write into a comment: confirm it first.** When it can't be verified, mark it
  `// fixme:` instead of inventing one.

## Tripwires

- **Tests run on Linux at deploy, but are written on Windows.**
  - Bun names a refused connection `ConnectionRefused` on Linux and `ECONNREFUSED` on Windows.
  - Path separators differ between the two.
  - Anything that matches on an error code or a path has to accept both forms.
- **Every file under `src/command/commands/` (except `*.test.ts`) must export a `Command`.**
  - `Command.test.ts` walks the folder and imports each file.
  - A helper module placed there fails the build. Put it under `src/discord/`, `src/game/` or `src/util/`.
  - A new command also has to be added to `Commands.ts`, or it never registers.
- **`Command` permissions default to `Perms.Owner`, and every bit given is required.**
  - A command meant for everyone needs `Perms.None`.
  - Several bits together mean all of them, not any one of them.
- **Main-thread code must not value-import `BuildRender.ts`.**
  - It reads every baked asset under `assets/builds/` when the module loads.
  - It runs on a worker (`BuildRenderWorker.ts`).
  - Main-thread code takes only `import type` from it.
  - A helper both sides need goes in a separate module such as `AssetImages.ts`.
- **`game/FeedSchemas.ts` is a hand copy of `oe-bun-kafka-client`'s `Topics.ts`.**
  - A `/kafka` feed stops for good, until a deploy, on the first message that doesn't match its copy.
  - Fields the copy doesn't name are only dropped, so a new optional field is safe.
  - A changed field, a new required field or a new enum value halts the feed. Update the copy in the same change
    as the client.
- **Never name a SQLite column after a keyword.** A quoted `"trigger"` silently degrades to a string literal.
- **Fetch user-supplied URLs only through `warpFetch` (`util/Warp.ts`).**
  - It goes out through the local WARP proxy, which refuses loopback and private addresses.
  - A plain `fetch` of a user's URL reaches the box's own network.
- **Shell heredocs mangle regex backslashes** (`\s`, `\d`, `\p`, `\[`). Write or edit code that contains a regex
  with the Edit or Write tool, never through a heredoc or `sed`.

## Writing code here

- **Comments: as few as possible; none is ideal.** Names and structure carry the meaning.
  - When one is needed, keep it to a short inline line about what the code can't say: where a magic number came
    from, an order that looks arbitrary but isn't, or an API quirk that would read as a mistake.
  - Never narrate what the code does, and never announce a fix.
  - Avoid metaphors; describe the mechanism literally.
- **JSDoc (`/** … */`) only on exported, public-facing APIs**, one line where possible. Nothing internal gets
  JSDoc.
- **Imports come from `@/…`, the path under `src/`** (tsconfig `paths`), with the `.ts` extension, never `./` or
  `../`. Biome rejects relative imports. A path that isn't an import, such as a
  `new Worker(new URL("…", import.meta.url))` URL, stays relative.
- **Naming:**
  - camelCase for functions and variables.
  - PascalCase only for types, classes, namespaces and exported object constants (`Config`, `Perms`, `Commands`).
  - SCREAMING_CASE for module-level constants.
- **Export nothing by default.** Export a value only when another file or a test reads it. Drop the export when
  the last outside reader goes.
- **Use guards, not nesting.** Return early. A guard whose body is only `return`, `continue` or `break` goes on
  one line without braces.
- **Use `type` for a record.** Use `interface` only where TypeScript needs one.
- **Search before writing a helper.** Look in `src/util/` (`Time`, `Image`, `StringMatch`, `RateLimit`, `Errors`,
  `Warp`) and in `discord/Log.ts` (`logEvent`, `when`, `who`).
- **Errors:**
  - Throw `UserError` for anything the user should see. `Dispatch.ts` shows its message as written.
  - Any other error is logged and answered with a generic message.
- **Discord output:**
  - Send with `allowedMentions: { parse: [] }` unless a ping is intended.
  - Messages must stay under 2,000 characters and embed descriptions under 4,096.
- **Every outbound `fetch` carries a `signal`**, usually `AbortSignal.timeout(...)`.
- **Settings live in `Config` (`src/Config.ts`), grouped by domain.** Secrets come from `env("NAME")`, which
  reads `.env`.
- **Formatting is enforced by Biome:** tabs, line width 120, double quotes, semicolons and trailing commas. Biome
  also bans `any` and `public` on class members. Run it rather than memorising it.

## Commands

```bash
bun install
bun run build       # typecheck + biome check + bun test + bundle: the deploy gate, must pass before a commit
bun run typecheck   # tsc --noEmit
bun x biome check --write src scripts                                  # format and organise imports
bun x biome lint --only=correctness/noUnusedImports --write --unsafe src scripts   # drop unused imports
bun test [path]
bun run start       # runs the bot; it logs in to Discord, so not for local checks
bun run authorize   # one-time OAuth, so the bot can set slash-command permissions
bun run scripts/bake-build-assets.ts <export dir> <game repo>   # regenerate assets/builds from a game export
```

## Source layout

```
src/
  index.ts       # startup only: starts each feature through start("name", ...) and registers the event handlers
  Config.ts      # Config, grouped by domain, and env()
  command/       # Command (the slash-command builder), Commands (the registry), Dispatch (permission check, errors)
    commands/    # one slash command per file; moderation/ and tools/
  discord/       # Discord-side features: Log, Permissions, CommandPerms, Paginate, Reminders, VoiceRooms, Honeypot…
  game/          # game servers: Kafka, Acks, GameCommands, Backend, Grants, OpenCloud, Publish, GameAlerts…
    builds/      # /builds: uploads, the software renderer and its worker, texture block images
  responses/     # message auto-replies: MessageResponder, phrase rules, reactions, replies
  util/          # shared helpers: Database, Errors, Time, Image, StringMatch, Filter, RateLimit, Warp…
scripts/         # authorize, bake-build-assets
assets/builds/   # baked block models, meshes and textures the renderer reads
```

A background feature exports `startX(...)` and is started in `index.ts`. Tests sit beside their file as
`X.test.ts` and use `bun:test`.
