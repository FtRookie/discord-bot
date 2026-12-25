import { Config, env } from "@/Config.ts";
import { UserError } from "@/util/Errors.ts";

/** The database has no row for this player: they have never saved. */
export class PlayerNotFound extends UserError {}

// a route answers a missing player with a JSON NOT_FOUND; Elysia answers an unmounted route (no BOT_TOKEN) with plain text
const isUnmounted = async (res: Response) =>
	res.status === 404 &&
	(
		(await res
			.clone()
			.json()
			.catch(() => undefined)) as { err_type?: string } | undefined
	)?.err_type !== "NOT_FOUND";

// the first of Config.backend.urls with the bot API to answer below 500; else the last answer
async function firstAnswer(path: string, init: RequestInit): Promise<Response> {
	let failed: Response | undefined;
	let unreachable = "no database configured";
	for (const base of Config.backend.urls) {
		try {
			const res = await fetch(`${base}${path}`, {
				...init,
				signal: AbortSignal.timeout(Config.backend.timeoutMs),
			});
			if (res.status < 500 && !(await isUnmounted(res))) return res;
			console.error(`[backend] ${init.method} ${base}${path} responded ${res.status}`);
			failed = res;
		} catch (err) {
			unreachable = err instanceof Error ? err.message : String(err);
			console.error(`[backend] ${init.method} ${base}${path} unreachable: ${unreachable}`);
		}
	}
	if (failed) return failed;
	throw new UserError(`Could not reach the database: ${unreachable}`);
}

/** The database servers' bot API, in Config.backend.urls order; each `Access Tokens/BOT_TOKEN` must equal BACKEND_TOKEN */
export async function backendRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await firstAnswer(`/bot${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${env("BACKEND_TOKEN")}`,
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});

	if (res.status === 401)
		throw new UserError("The database rejected the bot's token — BACKEND_TOKEN must equal its BOT_TOKEN.");
	if (await isUnmounted(res)) throw new UserError("The database has no bot API enabled — give it a BOT_TOKEN.");
	if (res.status === 404) throw new PlayerNotFound("The database has no saved data for that player.");
	if (res.status === 422) throw new UserError("The database refused that input as malformed.");

	const parsed = (await res.json().catch(() => undefined)) as (T & { error?: string }) | undefined;
	if (!res.ok || parsed === undefined || parsed.error !== undefined) {
		throw new UserError(
			`Database responded ${res.status}${parsed?.error ? `: ${parsed.error.slice(0, 300)}` : ""}`,
		);
	}

	return parsed;
}
