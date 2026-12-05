import { Config, env } from "../Config.ts";
import { UserError } from "../util/Errors.ts";

/** The database has no row for this player: they have never saved. */
export class PlayerNotFound extends UserError {}

/** The database server's bot API, over loopback; its `Access Tokens/BOT_TOKEN` must equal BACKEND_TOKEN. */
export async function backendRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
	let res: Response;
	try {
		res = await fetch(`${Config.backend.baseUrl}/bot${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${env("BACKEND_TOKEN")}`,
				...(body === undefined ? {} : { "Content-Type": "application/json" }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.timeout(Config.backend.timeoutMs),
		});
	} catch (err) {
		throw new UserError(`Could not reach the database: ${err instanceof Error ? err.message : err}`);
	}

	if (res.status === 401)
		throw new UserError("The database rejected the bot's token — BACKEND_TOKEN must equal its BOT_TOKEN.");
	if (res.status === 404) {
		// a route answers a missing player with a JSON NOT_FOUND; Elysia answers an unmounted route (no BOT_TOKEN)
		// with plain text
		const missing = (await res.json().catch(() => undefined)) as { err_type?: string } | undefined;
		if (missing?.err_type === "NOT_FOUND")
			throw new PlayerNotFound("The database has no saved data for that player.");
		throw new UserError("The database has no bot API enabled — give it a BOT_TOKEN.");
	}
	if (res.status === 422) throw new UserError("The database refused that input as malformed.");

	const parsed = (await res.json().catch(() => undefined)) as (T & { error?: string }) | undefined;
	if (!res.ok || parsed === undefined || parsed.error !== undefined) {
		throw new UserError(
			`Database responded ${res.status}${parsed?.error ? `: ${parsed.error.slice(0, 300)}` : ""}`,
		);
	}

	return parsed;
}
