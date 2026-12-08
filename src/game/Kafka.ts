import { Config } from "@/Config.ts";

// unset makes every call here a no-op; must equal the client's `Access Tokens/BOT_TOKEN`
const token = (): string | undefined => process.env.KAFKA_TOKEN || undefined;

export type KafkaEnvelope<T = unknown> = {
	eventId: string; // unique per message; the client drops a resent duplicate
	topic: string;
	at: number; // unix ms when it happened at the source, and the Kafka record timestamp
	server?: { jobId: string; placeVersion: number }; // set on everything a game server sends
	data: T; // already checked by the client against the topic's schema
};

export const kafkaEnabled = (): boolean => token() !== undefined;

const headers = (key: string) => ({ Authorization: `Bearer ${key}`, "Content-Type": "application/json" });

/** Throws unless the client accepted every message. */
export async function kafkaPublish(messages: KafkaEnvelope[]): Promise<void> {
	const key = token();
	if (!key) return;

	const res = await fetch(`${Config.kafka.baseUrl}/messages`, {
		method: "POST",
		headers: headers(key),
		body: JSON.stringify({ messages }),
		signal: AbortSignal.timeout(Config.kafka.timeoutMs),
	});
	const body = (await res.json().catch(() => undefined)) as
		| { error?: string; rejected?: { eventId: string; error: string }[] }
		| undefined;
	if (!res.ok) throw new Error(`Kafka client responded ${res.status}${body?.error ? `: ${body.error}` : ""}`);
	const rejected = body?.rejected?.[0];
	if (rejected) throw new Error(`Kafka client rejected ${rejected.eventId}: ${rejected.error}`);
}

/** One page, at most the client's 1,000, of a topic's messages with `at` after `since`, in the order Kafka received them */
export async function kafkaRead(topic: string, since: number): Promise<KafkaEnvelope[]> {
	const key = token();
	return key ? readSince(key, topic, since) : [];
}

async function readSince(key: string, topic: string, since: number): Promise<KafkaEnvelope[]> {
	const res = await fetch(`${Config.kafka.baseUrl}/messages/${topic}?since=${since}`, {
		headers: headers(key),
		signal: AbortSignal.timeout(Config.kafka.timeoutMs),
	});
	if (!res.ok) throw new Error(`Kafka client responded ${res.status}`);
	return ((await res.json()) as { messages: KafkaEnvelope[] }).messages;
}

/** Live over WebSocket. A reconnect, and `backfillMs` on first connect, read back, so `onMessage` may see one twice. */
export function kafkaSubscribe(
	topics: string[],
	onMessage: (envelope: KafkaEnvelope) => void,
	backfillMs?: number,
): void {
	const key = token();
	if (!key) {
		console.log("[kafka] KAFKA_TOKEN not set, not subscribing");
		return;
	}

	// a throw would drop the rest of the batch, and out of a WebSocket listener exits the process under Bun
	const deliver = (envelope: KafkaEnvelope) => {
		try {
			onMessage(envelope);
		} catch (err) {
			console.error(`[kafka] skipped ${envelope.topic} ${envelope.eventId}, its handler threw:`, err);
		}
	};

	// a later reconnect only reads from its own drop, so a read-back given up on is lost for good
	const readBack = (topic: string, since: number, attempt = 1) => {
		readSince(key, topic, since)
			.then((missed) => {
				for (const envelope of missed) deliver(envelope);
			})
			.catch((err) => {
				if (attempt >= Config.kafka.readBackAttempts) {
					console.error(`[kafka] read-back of ${topic} failed ${attempt} times, giving up:`, err);
					return;
				}
				console.warn(`[kafka] read-back of ${topic} failed (attempt ${attempt}), retrying:`, err);
				setTimeout(() => readBack(topic, since, attempt + 1), Config.kafka.reconnectMs);
			});
	};

	// the read-back subtracts the catch-up margin itself
	let droppedAt: number | undefined =
		backfillMs === undefined ? undefined : Date.now() - backfillMs + Config.kafka.catchUpMarginMs;
	const connect = () => {
		const ws = new WebSocket(`${Config.kafka.baseUrl.replace(/^http/, "ws")}/ws`, {
			headers: { Authorization: `Bearer ${key}` },
		});
		ws.addEventListener("open", () => {
			ws.send(JSON.stringify({ subscribe: topics }));
			if (droppedAt === undefined) return;

			// at is stamped at the source and batches arrive late, so the read-back starts a margin before the drop
			const since = droppedAt - Config.kafka.catchUpMarginMs;
			droppedAt = undefined;
			for (const topic of topics) readBack(topic, since);
		});
		ws.addEventListener("message", (event) => {
			let message: unknown;
			try {
				message = JSON.parse(String(event.data));
			} catch (err) {
				console.error("[kafka] dropped a frame that is not JSON:", err);
				return;
			}
			// `in` throws on a non-object, and nothing here would catch it
			if (typeof message !== "object" || message === null) {
				console.error("[kafka] dropped a frame that is not an object");
				return;
			}
			if ("eventId" in message) deliver(message as KafkaEnvelope);
			else if ("denied" in message && Array.isArray(message.denied) && message.denied.length > 0)
				console.error(`[kafka] not allowed to read: ${message.denied.join(", ")}`);
		});
		ws.addEventListener("close", () => {
			droppedAt ??= Date.now();
			setTimeout(connect, Config.kafka.reconnectMs);
		});
	};
	connect();
}
