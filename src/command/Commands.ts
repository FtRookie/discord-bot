import type { Command } from "@/command/Command.ts";
import { Announce } from "@/command/commands/moderation/Announce.ts";
import { Ban } from "@/command/commands/moderation/Ban.ts";
import { Banlog } from "@/command/commands/moderation/Banlog.ts";
import { BanPreset } from "@/command/commands/moderation/BanPreset.ts";
import { Blocks } from "@/command/commands/moderation/Blocks.ts";
import { Builds } from "@/command/commands/moderation/Builds.ts";
import { Detect } from "@/command/commands/moderation/Detect.ts";
import { Fling } from "@/command/commands/moderation/Fling.ts";
import { GrantAchievement } from "@/command/commands/moderation/GrantAchievement.ts";
import { JoinHistory } from "@/command/commands/moderation/JoinHistory.ts";
import { KafkaCommand } from "@/command/commands/moderation/KafkaCommand.ts";
import { Kick } from "@/command/commands/moderation/Kick.ts";
import { LogCommand } from "@/command/commands/moderation/LogCommand.ts";
import { Message } from "@/command/commands/moderation/Message.ts";
import { Mute } from "@/command/commands/moderation/Mute.ts";
import { Players } from "@/command/commands/moderation/Players.ts";
import { Servers } from "@/command/commands/moderation/Servers.ts";
import { SlotsOf } from "@/command/commands/moderation/SlotsOf.ts";
import { Smite } from "@/command/commands/moderation/Smite.ts";
import { Storage } from "@/command/commands/moderation/Storage.ts";
import { Unban } from "@/command/commands/moderation/Unban.ts";
import { Unwarn } from "@/command/commands/moderation/Unwarn.ts";
import { Verbal } from "@/command/commands/moderation/Verbal.ts";
import { VerifyMember } from "@/command/commands/moderation/VerifyMember.ts";
import { Warn } from "@/command/commands/moderation/Warn.ts";
import { WarnList } from "@/command/commands/moderation/WarnList.ts";
import { PhraseResponse } from "@/command/commands/PhraseResponse.ts";
import { Reaction } from "@/command/commands/Reaction.ts";
import { Reply } from "@/command/commands/Reply.ts";
import { Lookup } from "@/command/commands/tools/Lookup.ts";
import { Pixerialize } from "@/command/commands/tools/Pixerialize.ts";
import { Reminder } from "@/command/commands/tools/Reminder.ts";
import { Render } from "@/command/commands/tools/Render.ts";
import { Verify } from "@/command/commands/tools/Verify.ts";

export const Commands = [
	Reaction,
	Reply,
	PhraseResponse,
	Announce,
	Ban,
	BanPreset,
	Kick,
	Smite,
	Fling,
	Verbal,
	Warn,
	Mute,
	WarnList,
	Unwarn,
	Message,
	GrantAchievement,
	Unban,
	Banlog,
	Detect,
	Render,
	Pixerialize,
	Lookup,
	Reminder,
	Servers,
	Players,
	Builds,
	SlotsOf,
	JoinHistory,
	Blocks,
	Storage,
	Verify,
	VerifyMember,
	LogCommand,
	KafkaCommand,
] satisfies Command[];
