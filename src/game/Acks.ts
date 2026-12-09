import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";

export type ServerKind = "public" | "private" | "reserved";

// Refused: condition unmet, incl. partial success; Fail: bad argument or error; Nothing: declined or already run;
// Unsupported: not understood, usually a parity mismatch
type Outcome = "Success" | "Refused" | "Fail" | "Nothing" | "Unsupported";

export type CommandAck = {
	outcome: Outcome;
	response?: string;
	kind?: ServerKind;
	jobId: string; // Roblox game.JobId
	roster: string[]; // jobIds it has seen announce themselves
};

const RANK: Record<Outcome, number> = {
	Success: 0,
	Refused: 1,
	Fail: 2,
	Nothing: 3,
	Unsupported: 4,
};

/** Anything but Nothing or Unsupported: the server reached the command. */
export const acted = (o: Outcome): boolean => RANK[o] <= RANK.Fail;

export type targetedVerdict =
	| { readonly kind: "acted"; readonly ack: CommandAck; readonly outcome: Outcome }
	| { readonly kind: "unconfirmed"; readonly stale: CommandAck[] }
	| { readonly kind: "absent"; readonly answered: number }
	| { readonly kind: "silent" };

/** At most one server can act on a targeted command; a stale server makes "absent" unprovable ("unconfirmed"). */
export function targetedVerdict(acks: CommandAck[]): targetedVerdict {
	const actor = acks.find((ack) => acted(ack.outcome));
	if (actor) return { kind: "acted", ack: actor, outcome: actor.outcome };

	const stale = acks.filter((ack) => ack.outcome === "Unsupported");
	if (stale.length > 0) return { kind: "unconfirmed", stale };

	if (acks.length > 0) return { kind: "absent", answered: acks.length };
	return { kind: "silent" };
}

// commandId → jobId → ack; only ids the bot issued are inserted, so it cannot be grown remotely
const pending = new Map<string, Map<string, CommandAck>>();

/** Call before publishing, so its acknowledgements are recorded. */
export function openCommand(id: string) {
	pending.set(id, new Map());
}

export function peekAcks(id: string): CommandAck[] {
	return [...(pending.get(id)?.values() ?? [])];
}

export function closeCommand(id: string): CommandAck[] {
	const acks = peekAcks(id);
	pending.delete(id);
	listeners.delete(id);
	return acks;
}

export type AckListener = (acks: CommandAck[]) => Promise<void>;

const listeners = new Map<string, () => void>();

/** `onUpdate` is never re-entered; answers arriving mid-render collapse into one further pass. */
export async function collectAcks(id: string, windowMs: number, onUpdate?: AckListener): Promise<void> {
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
						await onUpdate(peekAcks(id));
					} catch {
						// a failed render must not cut the window short
					}
				} while (pending);
				rendering = false;
			})();
		});
	}

	// always the full window: liveness can't be queried, and a server booted seconds ago is in nobody's roster
	try {
		await new Promise((resolve) => setTimeout(resolve, windowMs));
	} finally {
		listeners.delete(id);
	}
}

/** Union of every roster: over-counting costs one reissue (ignored by id), under-counting skips a live server. */
export function knownServers(acks: CommandAck[]): Set<string> {
	const all = new Set<string>();
	for (const ack of acks) {
		all.add(ack.jobId);
		for (const jobId of ack.roster) all.add(jobId);
	}
	return all;
}

const MAX_KINDS = 500;
const kinds = new Map<string, ServerKind>();

function rememberKind(jobId: string, kind: ServerKind): void {
	kinds.delete(jobId);
	kinds.set(jobId, kind);
	if (kinds.size > MAX_KINDS) kinds.delete(kinds.keys().next().value as string);
}

/** Whether a server is public, private or reserved, as its last answer to a bot command said */
export const serverKind = (jobId: string): ServerKind | undefined => kinds.get(jobId);

/** Keyed by jobId, so one answer via both HTTP and Kafka counts once; false for an unknown id, without allocating. */
export function recordAck(id: string, ack: CommandAck): boolean {
	const acks = pending.get(id);
	if (!acks) return false;

	acks.set(ack.jobId, ack);
	if (ack.kind) rememberKind(ack.jobId, ack.kind);
	console.log(`[game] ack ${id} from ${ack.jobId} ${ack.outcome}`);
	listeners.get(id)?.();
	return true;
}

export function startKafkaAcks() {
	kafkaSubscribe(["game.command_execution"], (envelope) => {
		const answer = ackFromKafka(envelope);
		if (answer) recordAck(answer.commandId, answer.ack);
	});
}

/** The Kafka client already checked the topic schema (AckBody's shape); jobId comes from the envelope. */
export function ackFromKafka(envelope: KafkaEnvelope): { commandId: string; ack: CommandAck } | undefined {
	const jobId = envelope.server?.jobId;
	if (!jobId) return undefined;

	// knownServers iterates the roster later, so a malformed one is rejected here
	const data = envelope.data as (Omit<CommandAck, "jobId"> & { commandId: string }) | null;
	if (typeof data?.commandId !== "string" || !Array.isArray(data.roster)) return undefined;
	const { commandId, ...ack } = data;
	return { commandId, ack: { ...ack, jobId } };
}
