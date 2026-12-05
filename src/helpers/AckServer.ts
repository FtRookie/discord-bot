import { timingSafeEqual } from "node:crypto";
import { Elysia, t } from "elysia";
import { Config, Env } from "../Config.ts";
import { RecordBuilds } from "./BuildUploads.ts";
import { CommandsSince } from "./GameCommands.ts";
import { type KafkaEnvelope, KafkaSubscribe } from "./Kafka.ts";

export type ServerKind = "public" | "private" | "reserved";

/**
 * Response code to a command the server replied with
 ** Success -> Successfully executed on this server
 ** Refused -> A condition was not met and the command could not be executed, includes Partial success
 ** Fail -> An argument was invalid or an unexpected error occured
 ** Nothing -> This server decided to not take action, or has already executed this command
 ** Unsupported -> This server does not understand the command, usually parity mismatch
 */
export type Outcome = "Success" | "Refused" | "Fail" | "Nothing" | "Unsupported";

export type CommandAck = {
	outcome: Outcome;
	response?: string;
	kind?: ServerKind;
	jobId: string; // the answering server's Roblox game.JobId
	roster: string[]; // jobIds it has seen announce themselves
};

const RANK: Record<Outcome, number> = {
	Success: 0,
	Refused: 1,
	Fail: 2,
	Nothing: 3,
	Unsupported: 4,
};

/** True when the server reached the command at all — anything but Nothing or Unsupported. */
export const Acted = (o: Outcome): boolean => RANK[o] <= RANK.Fail;

export type TargetedVerdict =
	| { readonly kind: "acted"; readonly ack: CommandAck; readonly outcome: Outcome }
	| { readonly kind: "unconfirmed"; readonly stale: CommandAck[] }
	| { readonly kind: "absent"; readonly answered: number }
	| { readonly kind: "silent" };

/**
 * At most one server can act on a targeted command, so its acknowledgements collapse to one verdict: the
 * actor if one answered, else "unconfirmed" when a server was too stale to check and "absent" therefore
 * can't be proven, else "absent" when every answer was Nothing, else "silent".
 */
export function TargetedVerdict(acks: CommandAck[]): TargetedVerdict {
	const actor = acks.find((ack) => Acted(ack.outcome));
	if (actor) return { kind: "acted", ack: actor, outcome: actor.outcome };

	const stale = acks.filter((ack) => ack.outcome === "Unsupported");
	if (stale.length > 0) return { kind: "unconfirmed", stale };

	if (acks.length > 0) return { kind: "absent", answered: acks.length };
	return { kind: "silent" };
}

// commandId → jobId → ack. Only ids the bot issued are ever inserted, so this cannot be grown remotely.
const pending = new Map<string, Map<string, CommandAck>>();

/** Call before publishing a command, so its acknowledgements have somewhere to land. */
export function OpenCommand(id: string) {
	pending.set(id, new Map());
}

export function PeekAcks(id: string): CommandAck[] {
	return [...(pending.get(id)?.values() ?? [])];
}

export function CloseCommand(id: string): CommandAck[] {
	const acks = PeekAcks(id);
	pending.delete(id);
	listeners.delete(id);
	return acks;
}

export type AckListener = (acks: CommandAck[]) => Promise<void>;

const listeners = new Map<string, () => void>();

/**
 * Hold for the acknowledgement window, running `onUpdate` as answers land so a caller can show progress
 * instead of a spinner. The window is always waited out in full: liveness cannot be queried, so a server that
 * has not answered is indistinguishable from one that does not exist, and a roster that merely looks complete
 * proves nothing — a server booted seconds ago is in nobody's roster yet, and stopping on its own answer
 * would report it as the only one alive.
 *
 * Renders are coalesced. `onUpdate` is never re-entered, and answers arriving mid-render collapse into one
 * further pass, so a slow edit cannot queue up behind itself however fast the acknowledgements arrive.
 */
export async function CollectAcks(id: string, windowMs: number, onUpdate?: AckListener): Promise<void> {
	if (onUpdate) {
		let rendering = false;
		let pending = false;
		listeners.set(id, () => {
			if (rendering) {
				pending = true;
				return;
			}
			void (async () => {
				rendering = true;
				do {
					pending = false;
					try {
						await onUpdate(PeekAcks(id));
					} catch {
						// a failed render must not cut the window short
					}
				} while (pending);
				rendering = false;
			})();
		});
	}

	try {
		await new Promise((resolve) => setTimeout(resolve, windowMs));
	} finally {
		listeners.delete(id);
	}
}

/**
 * Every server anyone reported, unioned across acknowledgements. Views legitimately disagree — a server that
 * started seconds ago isn't in everyone's map yet, a dying one expires at slightly different moments, and the
 * occasional announce is dropped. Union errs toward believing a server exists because the two mistakes aren't
 * symmetric: over-counting costs one wasted reissue (already-run servers ignore the repeat by id), while
 * under-counting means a live server silently never receives the command.
 */
export function KnownServers(acks: CommandAck[]): Set<string> {
	const all = new Set<string>();
	for (const ack of acks) {
		all.add(ack.jobId);
		for (const jobId of ack.roster) all.add(jobId);
	}
	return all;
}

const equals = (a: string, b: string) => {
	const left = Buffer.from(a);
	const right = Buffer.from(b);
	return left.length === right.length && timingSafeEqual(left, right);
};

// Acknowledgements are uniform across every command, so unlike the envelope this has one fixed shape. It is
// also the only side needing runtime validation: it's where bytes from outside cross into the bot.
const AckBody = t.Object({
	jobId: t.String({ minLength: 1, maxLength: 64 }),
	outcome: t.Union([
		t.Literal("Success"),
		t.Literal("Refused"),
		t.Literal("Fail"),
		t.Literal("Nothing"),
		t.Literal("Unsupported"),
	]),
	response: t.Optional(t.String({ maxLength: 2000 })),
	kind: t.Optional(t.Union([t.Literal("public"), t.Literal("private"), t.Literal("reserved")])),
	// uncapped: a maxItems ceiling would reject every acknowledgement the day the roster crossed it.
	// maxRequestBodySize bounds runaway payloads instead, capping the resource without capping server count.
	roster: t.Array(t.String({ minLength: 1, maxLength: 64 })),
});

/**
 * One server's answer, from either path (`POST /ack/:id` or Kafka). Keyed by jobId, so the same answer arriving
 * both ways counts once. False for an unrecognised id: a server answering a concluded command, or someone
 * probing — must not allocate.
 */
export function RecordAck(id: string, ack: CommandAck): boolean {
	const acks = pending.get(id);
	if (!acks) return false;

	acks.set(ack.jobId, ack);
	console.log(`[game] ack ${id} from ${ack.jobId} ${ack.outcome}`);
	listeners.get(id)?.();
	return true;
}

/**
 * Acknowledgements the game publishes to `game.command_execution`. The client has already checked them against
 * the topic's schema, the same shape `AckBody` checks here; the jobId comes from the envelope.
 */
export function StartKafkaAcks() {
	KafkaSubscribe(["game.command_execution"], (envelope) => {
		const answer = AckFromKafka(envelope);
		if (answer) RecordAck(answer.commandId, answer.ack);
	});
}

export function AckFromKafka(envelope: KafkaEnvelope): { commandId: string; ack: CommandAck } | undefined {
	const jobId = envelope.server?.jobId;
	if (!jobId) return undefined;

	// KnownServers iterates the roster later, away from here, so a malformed ack has to stop at the door
	const data = envelope.data as (Omit<CommandAck, "jobId"> & { commandId: string }) | null;
	if (typeof data?.commandId !== "string" || !Array.isArray(data.roster)) return undefined;
	const { commandId, ...ack } = data;
	return { commandId, ack: { ...ack, jobId } };
}

/**
 * The bot's inbound half of the game↔bot channel: live servers POST here to acknowledge a command they were
 * issued. Ack-only by design — a leaked secret forges an acknowledgement, and never triggers an action.
 */
export function StartGameChannel() {
	const expected = `Bearer ${Env("GAME_SHARED_SECRET")}`;

	new Elysia()
		.onBeforeHandle(({ headers, set }) => {
			if (!equals(headers.authorization ?? "", expected)) {
				set.status = 401;
				return "Unauthorized";
			}
		})
		.post(
			`${Config.ack.path}/:id`,
			({ params, body }) =>
				RecordAck(params.id, body)
					? new Response(null, { status: 204 })
					: new Response("Unknown command", { status: 409 }),
			{ params: t.Object({ id: t.String({ minLength: 1, maxLength: 64 }) }), body: AckBody },
		)
		// a server's blocks for /builds, in one or more posts: data only, accepted just for an open `builds` command, so a leaked
		// secret can add a picture to a reply already in flight and nothing more
		.post(
			`${Config.ack.path}/:id/builds`,
			async ({ params, query, headers, request }) => {
				const body = new Uint8Array(await request.arrayBuffer());
				const encoding = headers["content-encoding"] ?? null;
				const { status, reason } = RecordBuilds(
					params.id,
					query.jobId,
					query.part ?? 1,
					query.of ?? 1,
					body,
					encoding,
				);
				return new Response(reason ?? null, { status });
			},
			{
				parse: "none",
				params: t.Object({ id: t.String({ minLength: 1, maxLength: 64 }) }),
				query: t.Object({
					jobId: t.String({ minLength: 1, maxLength: 64 }),
					part: t.Optional(t.Numeric()),
					of: t.Optional(t.Numeric()),
				}),
			},
		)
		// catch-up for whatever MessagingService dropped: servers poll with the newest issuedAt they hold, so
		// a dropped push costs latency rather than a missed command
		.get("/commands", ({ query }) => CommandsSince(Number(query.since ?? 0)), {
			query: t.Object({ since: t.Optional(t.String()) }),
		})
		.listen({
			hostname: Config.ack.hostname,
			port: Config.ack.port,
			maxRequestBodySize: Config.ack.maxBodyBytes,
		});

	console.log(`[game] channel listening on ${Config.ack.hostname}:${Config.ack.port}`);
}
