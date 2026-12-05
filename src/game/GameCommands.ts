import { randomUUID } from "node:crypto";
import { Config } from "../Config.ts";
import { UserError } from "../util/Errors.ts";
import type { AckListener, CommandAck } from "./Acks.ts";
import { CloseCommand, CollectAcks, OpenCommand } from "./Acks.ts";
import { KafkaEnabled, type KafkaEnvelope, KafkaPublish } from "./Kafka.ts";
import { PublishMessage } from "./OpenCloud.ts";

export const COMMAND_TOPIC = "COMMAND";

export type CommandEnvelope = {
	id: string;
	name: string;
	issuedAt: number; // bot-stamped, so servers only ever compare a watermark against this clock
	args?: Record<string, unknown>;
	targetJobId?: string; // only this server acts, every other answers Nothing; omitted = broadcast
};

// Recent commands, oldest first — what the game's catch-up poll reads, so a command whose push failed still
// gets delivered, late. A buffer, not a history: trimmed by age.
const log: CommandEnvelope[] = [];
const LOG_TTL_MS = 10 * 60 * 1000;

const trim = () => {
	const cutoff = Date.now() - LOG_TTL_MS;
	while (log.length > 0 && (log[0]?.issuedAt ?? 0) < cutoff) log.shift();
};

export function CommandsSince(since: number): CommandEnvelope[] {
	trim();
	return log.filter((command) => command.issuedAt > since);
}

export function GetCommand(id: string): CommandEnvelope | undefined {
	return log.find((command) => command.id === id);
}

/** Separate from publishing so a retry re-pushes the same id; a new id per attempt would warn players twice */
export function CreateCommand(name: string, args?: Record<string, unknown>, targetJobId?: string): CommandEnvelope {
	// JSON.stringify drops `targetJobId: undefined`, so an untargeted command carries no such field
	const command: CommandEnvelope = { id: randomUUID(), name, issuedAt: Date.now(), args, targetJobId };

	OpenCommand(command.id);
	log.push(command);
	trim();

	return command;
}

export function ToKafkaCommand(command: CommandEnvelope): KafkaEnvelope {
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

/**
 * Kafka, plus the MessagingService push for a server that can't reach it. Throws only when both fail, with the
 * push's error, worded for a Discord reply.
 */
export async function PublishCommand(command: CommandEnvelope): Promise<void> {
	if (!KafkaEnabled()) return PublishMessage(COMMAND_TOPIC, command);

	const [push, kafka] = await Promise.allSettled([
		PublishMessage(COMMAND_TOPIC, command),
		KafkaPublish([ToKafkaCommand(command)]),
	]);
	if (kafka.status === "rejected") console.error(`[kafka] command ${command.id} not published:`, kafka.reason);
	if (push.status === "rejected") {
		if (kafka.status === "rejected") throw push.reason;
		console.error(`[game] command ${command.id} push failed, delivered through Kafka only:`, push.reason);
	}
}

/** Publish, wait out the ack window, return what answered. `onUpdate` runs as answers arrive, for partial results */
export async function PublishAndCollect(command: CommandEnvelope, onUpdate?: AckListener): Promise<CommandAck[]> {
	try {
		await PublishCommand(command);
	} catch (err) {
		// withdrawn so "not sent, try again" is always true; whether a polling server would run it late is unknowable
		withdraw(command.id);
		CloseCommand(command.id);
		console.error(`[game] command ${command.id} not published by any path, withdrawn:`, err);
		const why = err instanceof UserError ? err.message : "Couldn't reach the game servers.";
		throw new UserError(`${why}\nIt was not sent, so nothing will run. Try again in a moment.`);
	}
	try {
		await CollectAcks(command.id, Config.probe.windowMs, onUpdate);
	} catch (err) {
		CloseCommand(command.id);
		throw err;
	}
	return CloseCommand(command.id);
}
