import { afterAll, beforeAll, expect, test } from "bun:test";
import { Config } from "@/Config.ts";
import { type KafkaEnvelope, kafkaSubscribe } from "@/game/Kafka.ts";

const envelope = (eventId: string): KafkaEnvelope => ({ eventId, topic: "t", at: 1, data: {} });

let server: ReturnType<typeof Bun.serve>;
let readBackCalls = 0;
const original = { ...Config.kafka };

beforeAll(() => {
	server = Bun.serve({
		port: 0,
		fetch(req, srv) {
			if (srv.upgrade(req, { data: undefined })) return;
			// the first two read-backs fail, the third returns a batch whose first message the handler throws on
			readBackCalls++;
			if (readBackCalls < 3) return new Response("down", { status: 503 });
			return Response.json({ messages: [envelope("throws"), envelope("after-throw")] });
		},
		websocket: {
			open(ws) {
				for (const frame of [
					"not json",
					"null",
					"5",
					JSON.stringify(envelope("throws")),
					JSON.stringify(envelope("live")),
				])
					ws.send(frame);
			},
			message() {},
		},
	});
	Object.assign(Config.kafka, { baseUrl: `http://127.0.0.1:${server.port}`, reconnectMs: 20, readBackAttempts: 3 });
	process.env.KAFKA_TOKEN = "tok";
});

afterAll(() => {
	server.stop(true);
	Object.assign(Config.kafka, original);
	delete process.env.KAFKA_TOKEN;
});

test("bad frames and a throwing handler skip one message each; a failing read-back is retried", async () => {
	const seen: string[] = [];
	kafkaSubscribe(
		["t"],
		(message) => {
			if (message.eventId === "throws") throw new Error("handler bug");
			seen.push(message.eventId);
		},
		60_000,
	);

	const deadline = Date.now() + 3000;
	while (!(seen.includes("live") && seen.includes("after-throw")) && Date.now() < deadline) await Bun.sleep(10);

	expect(seen).toContain("live");
	expect(seen).toContain("after-throw");
	expect(readBackCalls).toBe(3);
});
