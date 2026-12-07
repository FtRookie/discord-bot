import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";

export type ServerKind = "public" | "private" | "reserved";

/**
 * A server's reply to a command. Refused: a condition unmet, incl. partial success; Fail: invalid argument or
 * unexpected error; Nothing: declined or already executed; Unsupported: not understood, usually parity mismatch.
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

/** Server reached the command at all: anything but Nothing or Unsupported. */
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

// commandId → jobId → ack. Only ids the bot issued are ever inserted, so this cannot be grown remotely.
const pending = new Map<string, Map<string, CommandAck>>();

// before publishing, so its acknowledgements are recorded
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

// onUpdate is never re-entered; answers arriving mid-render collapse into one further pass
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

// rosters disagree (new server, dying one, dropped announce); union, as over-counting costs one reissue (ignored
// by id) while under-counting means a live server never receives the command
export function knownServers(acks: CommandAck[]): Set<string> {
	const all = new Set<string>();
	for (const ack of acks) {
		all.add(ack.jobId);
		for (const jobId of ack.roster) all.add(jobId);
	}
	return all;
}

/**
 * Keyed by jobId, so one answer via both `POST /ack/:id` and Kafka counts once.
 * False for an unknown id (concluded command, or a probe); must not allocate.
 */
export function recordAck(id: string, ack: CommandAck): boolean {
	const acks = pending.get(id);
	if (!acks) return false;

	acks.set(ack.jobId, ack);
	console.log(`[game] ack ${id} from ${ack.jobId} ${ack.outcome}`);
	listeners.get(id)?.();
	return true;
}

// the client already checked these against the topic schema (AckBody's shape); jobId comes from the envelope
export function startKafkaAcks() {
	kafkaSubscribe(["game.command_execution"], (envelope) => {
		const answer = ackFromKafka(envelope);
		if (answer) recordAck(answer.commandId, answer.ack);
	});
}

export function ackFromKafka(envelope: KafkaEnvelope): { commandId: string; ack: CommandAck } | undefined {
	const jobId = envelope.server?.jobId;
	if (!jobId) return undefined;

	// knownServers iterates the roster later, away from here, so a malformed ack has to stop at the door
	const data = envelope.data as (Omit<CommandAck, "jobId"> & { commandId: string }) | null;
	if (typeof data?.commandId !== "string" || !Array.isArray(data.roster)) return undefined;
	const { commandId, ...ack } = data;
	return { commandId, ack: { ...ack, jobId } };
}
