import type { Command } from "./Command.ts";
import { Announce } from "./commands/moderation/Announce.ts";
import { Ban } from "./commands/moderation/Ban.ts";
import { Banlog } from "./commands/moderation/Banlog.ts";
import { Blocks } from "./commands/moderation/Blocks.ts";
import { Builds } from "./commands/moderation/Builds.ts";
import { Kick } from "./commands/moderation/Kick.ts";
import { LogCommand } from "./commands/moderation/LogCommand.ts";
import { Players } from "./commands/moderation/Players.ts";
import { Servers } from "./commands/moderation/Servers.ts";
import { Storage } from "./commands/moderation/Storage.ts";
import { Unban } from "./commands/moderation/Unban.ts";
import { PhraseResponse } from "./commands/PhraseResponse.ts";
import { Reaction } from "./commands/Reaction.ts";
import { Reply } from "./commands/Reply.ts";
import { Pixerialize } from "./commands/tools/Pixerialize.ts";
import { Reminder } from "./commands/tools/Reminder.ts";
import { Render } from "./commands/tools/Render.ts";
import { Userid } from "./commands/tools/UserID.ts";
import { Verify } from "./commands/tools/Verify.ts";

export const Commands = [
	Reaction,
	Reply,
	PhraseResponse,
	Announce,
	Ban,
	Kick,
	Unban,
	Banlog,
	Render,
	Pixerialize,
	Userid,
	Reminder,
	Servers,
	Players,
	Builds,
	Blocks,
	Storage,
	// Lua,
	Verify,
	LogCommand,
] satisfies Command[];
