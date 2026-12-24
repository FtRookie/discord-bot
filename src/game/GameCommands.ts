import { randomUUID } from "node:crypto";
import { Config } from "@/Config.ts";
import type { AckListener, CommandAck, ServerKind } from "@/game/Acks.ts";
import { closeCommand, collectAcks, openCommand, serverKind } from "@/game/Acks.ts";
import { type KafkaEnvelope, kafkaEnabled, kafkaPublish } from "@/game/Kafka.ts";
import { publishMessage } from "@/game/OpenCloud.ts";
import { UserError } from "@/util/Errors.ts";

const COMMAND_TOPIC = "COMMAND";

export type CommandEnvelope = {
	id: string;
	name: string;
	issuedAt: number; // bot-stamped, so servers only ever compare a watermark against this clock
	args?: Record<string, unknown>;
	targetJobId?: string; // only this server acts, every other answers Nothing; omitted = broadcast
};

// oldest first; the game's catch-up poll reads it, so a command whose push failed is still delivered late
const log: CommandEnvelope[] = [];
const LOG_TTL_MS = 10 * 60 * 1000;

const trim = () => {
	const cutoff = Date.now() - LOG_TTL_MS;
	while (log.length > 0 && (log[0]?.issuedAt ?? 0) < cutoff) log.shift();
};

export function commandsSince(since: number): CommandEnvelope[] {
	trim();
	return log.filter((command) => command.issuedAt > since);
}

export function getCommand(id: string): CommandEnvelope | undefined {
	return log.find((command) => command.id === id);
}

/** Separate from publishing so a retry re-pushes the same id; a new id per attempt would warn players twice */
export function createCommand(name: string, args?: Record<string, unknown>, targetJobId?: string): CommandEnvelope {
	// JSON.stringify drops `targetJobId: undefined`, so an untargeted command carries no such field
	const command: CommandEnvelope = { id: randomUUID(), name, issuedAt: Date.now(), args, targetJobId };

	openCommand(command.id);
	log.push(command);
	trim();

	return command;
}

export function toKafkaCommand(command: CommandEnvelope): KafkaEnvelope {
	return {
		eventId: command.id,
		topic: "bot.command",
		at: command.issuedAt,
		data: { name: command.name, args: command.args, targetJobId: command.targetJobId },
	};
}

function withdraw(id: string) {
	const index = log.findIndex((command) => command.id === id);
	if (index >= 0) log.splice(index, 1);
}

/** Kafka plus a MessagingService push; throws only when both fail, with the push's Discord-worded error. */
export async function publishCommand(command: CommandEnvelope): Promise<void> {
	if (!kafkaEnabled()) return publishMessage(COMMAND_TOPIC, command);

	const [push, kafka] = await Promise.allSettled([
		publishMessage(COMMAND_TOPIC, command),
		kafkaPublish([toKafkaCommand(command)]),
	]);
	if (kafka.status === "rejected") console.error(`[kafka] command ${command.id} not published:`, kafka.reason);
	if (push.status === "rejected") {
		if (kafka.status === "rejected") throw push.reason;
		console.error(`[game] command ${command.id} push failed, delivered through Kafka only:`, push.reason);
	}
}

/** Publish, wait out the ack window, return what answered. `onUpdate` runs as answers arrive, for partial results */
export async function publishAndCollect(command: CommandEnvelope, onUpdate?: AckListener): Promise<CommandAck[]> {
	try {
		await publishCommand(command);
	} catch (err) {
		// withdrawn so "not sent, try again" is always true; whether a polling server would run it late is unknowable
		withdraw(command.id);
		closeCommand(command.id);
		console.error(`[game] command ${command.id} not published by any path, withdrawn:`, err);
		const why = err instanceof UserError ? err.message : "Couldn't reach the game servers.";
		throw new UserError(`${why}\nIt was not sent, so nothing will run. Try again in a moment.`);
	}
	try {
		await collectAcks(command.id, Config.probe.windowMs, onUpdate);
	} catch (err) {
		closeCommand(command.id);
		throw err;
	}
	return closeCommand(command.id);
}

let probing: Promise<unknown> | undefined;

/** A server's kind, which it says only in answer to a command: an unknown one is pinged first, probes sharing one */
export async function probeServerKind(jobId: string): Promise<ServerKind | undefined> {
	if (!serverKind(jobId)) {
		probing ??= publishAndCollect(createCommand("ping"))
			.catch(() => [])
			.finally(() => {
				probing = undefined;
			});
		await probing;
	}
	return serverKind(jobId);
}
