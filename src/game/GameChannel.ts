import { timingSafeEqual } from "node:crypto";
import { Elysia, t } from "elysia";
import { Config, env } from "@/Config.ts";
import { recordAck } from "@/game/Acks.ts";
import { recordBuilds } from "@/game/builds/BuildUploads.ts";
import { commandsSince } from "@/game/GameCommands.ts";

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

// ack-only: a leaked secret forges an acknowledgement, never triggers an action
export function startGameChannel() {
	const expected = `Bearer ${env("GAME_SHARED_SECRET")}`;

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
				recordAck(params.id, body)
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
				const { status, reason } = recordBuilds(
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
		.get("/commands", ({ query }) => commandsSince(Number(query.since ?? 0)), {
			query: t.Object({ since: t.Optional(t.String()) }),
		})
		.listen({
			hostname: Config.ack.hostname,
			port: Config.ack.port,
			maxRequestBodySize: Config.ack.maxBodyBytes,
		});

	console.log(`[game] channel listening on ${Config.ack.hostname}:${Config.ack.port}`);
}
