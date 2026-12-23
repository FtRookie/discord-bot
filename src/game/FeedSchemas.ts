import { type TSchema, Type as t } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

// the payloads FeedFormats.ts lays out, copied from oe-bun-kafka-client's Topics.ts; keep the two in step

const UserId = t.Integer({ minimum: 1 });
const ActionSource = t.Union([t.Literal("admin"), t.Literal("anticheat"), t.Literal("bot"), t.Literal("system")]);
const Counts = t.Record(t.String(), t.Integer({ minimum: 0 }));
const Device = t.Union([t.Literal("Desktop"), t.Literal("Touch"), t.Literal("Gamepad")]);
const Text = t.String();

const SCHEMAS: Record<string, TSchema> = {
	"game.donation": t.Object({ userId: UserId, productId: t.Integer(), robux: t.Integer(), purchaseId: Text }),
	"game.survey": t.Object({
		rating: t.Integer({ minimum: 1, maximum: 5 }),
		text: t.Optional(Text),
		device: Device,
		placeVersion: t.Integer(),
	}),
	"game.purchase_prompt": t.Object({
		userId: UserId,
		kind: t.Union([t.Literal("product"), t.Literal("pass")]),
		id: t.Integer(),
		closedPurchased: t.Boolean(),
		step: t.Optional(t.Integer()),
		total: t.Optional(t.Integer()),
		firstTime: t.Optional(t.Boolean()),
	}),
	"game.slot_op": t.Object({
		userId: UserId,
		slot: t.Integer(),
		op: t.Union([t.Literal("load"), t.Literal("save"), t.Literal("refused")]),
		ms: t.Optional(t.Integer()),
		bytes: t.Optional(t.Integer()),
		characters: t.Optional(t.Integer()),
		error: t.Optional(Text),
	}),
	"game.command_execution": t.Object({
		commandId: Text,
		outcome: t.Union([
			t.Literal("Success"),
			t.Literal("Refused"),
			t.Literal("Fail"),
			t.Literal("Nothing"),
			t.Literal("Unsupported"),
		]),
		response: t.Optional(Text),
		kind: t.Optional(t.Union([t.Literal("public"), t.Literal("private"), t.Literal("reserved")])),
		roster: t.Array(Text),
	}),
	"game.bug_report": t.Object({
		userId: UserId,
		topic: Text,
		body: Text,
		details: t.Optional(Text),
		device: Device,
		// sent by the game (BugReportPopup) but not named in Topics.ts; a string, so a new severity can't halt the feed
		severity: t.Optional(Text),
		modelError: t.Optional(t.Boolean()),
	}),
	"game.player_report": t.Object({
		reporterId: UserId,
		targetId: UserId,
		targetName: Text,
		reason: Text,
		body: Text,
	}),
	"game.player_ban": t.Object({
		userId: UserId,
		source: ActionSource,
		by: t.Optional(UserId),
		displayReason: t.Optional(Text),
		privateReason: t.Optional(Text),
		until: t.Optional(t.Number()),
	}),
	"game.player_unban": t.Object({ userId: UserId, source: ActionSource, by: t.Optional(UserId) }),
	"game.player_kick": t.Object({
		userId: UserId,
		source: ActionSource,
		by: t.Optional(UserId),
		displayReason: t.Optional(Text),
		privateReason: t.Optional(Text),
	}),
	"game.tutorial": t.Object({
		userId: UserId,
		event: t.Union([t.Literal("step"), t.Literal("finished"), t.Literal("stopped"), t.Literal("skipped")]),
		tutorial: Text,
		step: t.Optional(t.Integer()),
		total: t.Optional(t.Integer()),
		firstTime: t.Optional(t.Boolean()),
	}),
	"game.join_leave": t.Object({
		userId: UserId,
		joined: t.Boolean(),
		session: t.Optional(
			t.Object({
				minutes: t.Number(),
				modeMinutes: t.Optional(t.Record(t.String(), t.Number())),
				counts: t.Optional(Counts),
			}),
		),
	}),
	"game.save_export": t.Object({
		userId: UserId,
		mode: t.Union([t.Literal("reference"), t.Literal("static")]),
		currentBuild: t.Boolean(),
		slot: t.Optional(t.Integer()),
		isPublic: t.Boolean(),
		expiration: t.Union([
			t.Literal("5m"),
			t.Literal("1h"),
			t.Literal("1d"),
			t.Literal("7d"),
			t.Literal("30d"),
			t.Literal("forever"),
		]),
		whitelist: t.Array(UserId),
		blacklist: t.Array(UserId),
		listsChecked: t.Boolean(),
		contentHash: Text,
		blockCount: t.Integer(),
	}),
	"game.save_import": t.Object({
		userId: UserId,
		stage: t.Union([t.Literal("validate"), t.Literal("execute")]),
		outcome: t.Union([t.Literal("refused"), t.Literal("imported"), t.Literal("failed")]),
		reason: t.Optional(Text),
		creatorId: t.Optional(UserId),
		mode: t.Optional(t.Union([t.Literal("reference"), t.Literal("static")])),
		contentHash: t.Optional(Text),
		blockCount: t.Optional(t.Integer()),
		invalidBlocks: t.Optional(t.Integer()),
		skippedInvalid: t.Optional(t.Boolean()),
		overwrote: t.Optional(t.Boolean()),
		shifted: t.Optional(t.Boolean()),
	}),
	"game.chat": t.Object({ userId: UserId, channel: Text, text: t.Optional(Text) }),
	"game.block_content.image": t.Object({ userId: UserId, block: Text, assetId: Text }),
	"game.block_content.sound": t.Object({
		userId: UserId,
		block: Text,
		soundId: Text,
		volume: t.Optional(t.Number()),
	}),
	"game.block_content.speech": t.Object({ userId: UserId, block: Text, text: Text }),
	"game.block_content.loud": t.Object({
		userId: UserId,
		block: Text,
		soundId: Text,
		volume: t.Optional(t.Number()),
		peak: t.Integer(),
		mean: t.Integer(),
	}),
	"game.anticheat": t.Object({
		userId: t.Optional(UserId),
		kind: Text,
		details: t.Optional(Text),
		count: t.Optional(t.Integer()),
	}),
	"game.malformed_remote": t.Object({ userId: UserId, remote: Text, details: t.Optional(Text) }),
	"game.server_lifecycle": t.Object({ state: t.Union([t.Literal("start"), t.Literal("shutdown")]) }),
	"game.server_stats": t.Object({
		players: t.Integer(),
		maxPlayers: t.Integer(),
		memoryMb: t.Number(),
		luauHeapMb: t.Optional(t.Number()),
		physicsFpsMean: t.Optional(t.Number()),
		physicsFpsMin: t.Optional(t.Number()),
		fpsLow1Percent: t.Optional(t.Number()),
		heartbeatMsMax: t.Optional(t.Number()),
		physicsStepMsMax: t.Optional(t.Number()),
		pingMsMedian: t.Optional(t.Number()),
		pingMsMax: t.Optional(t.Number()),
		highLoad: t.Optional(t.Boolean()),
		region: t.Optional(Text),
		databaseUp: t.Optional(t.Boolean()),
		inRideMode: t.Optional(t.Array(t.Object({ userId: UserId, blocks: t.Integer() }))),
		instances: t.Optional(t.Integer()),
		uptimeMinutes: t.Optional(t.Integer()),
		kafka: t.Optional(t.Object({ queued: t.Integer(), dropped: t.Integer() })),
		tallies: t.Optional(t.Record(t.String(), Counts)),
		clients: t.Optional(
			t.Record(
				t.String(),
				t.Object({
					players: t.Integer(),
					fpsMedian: t.Number(),
					fpsMin: t.Number(),
					memoryMbMedian: t.Number(),
					qualityMedian: t.Number(),
				}),
			),
		),
	}),
	"game.error": t.Object({
		source: t.Union([t.Literal("script"), t.Literal("datastore"), t.Literal("save"), t.Literal("client")]),
		message: Text,
		stack: t.Optional(Text),
		count: t.Integer(),
	}),
	"game.publish": t.Object({
		version: t.Integer(),
		placeId: t.Integer(),
		announce: t.Optional(t.Boolean()),
		restart: t.Optional(t.Boolean()),
	}),
};

/** The payload with any fields the schema doesn't name removed, or why it doesn't fit the schema */
export type Checked = { ok: true; data: unknown } | { ok: false; reason: string };

export function checkPayload(topic: string, data: unknown): Checked {
	const schema = SCHEMAS[topic];
	if (!schema) return { ok: false, reason: "the bot has no schema for this topic" };
	if (!Value.Check(schema, data)) {
		const first = Value.Errors(schema, data).First();
		return { ok: false, reason: first ? `${first.path || "/"}: ${first.message}` : "does not match" };
	}
	return { ok: true, data: Value.Clean(schema, Value.Clone(data)) };
}

/** Topics with a schema, for checking the feed list against */
export const schemaTopics = () => Object.keys(SCHEMAS);
