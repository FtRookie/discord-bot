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

async function send(base: string, method: string, path: string, body: unknown): Promise<Response> {
	return fetch(`${base}/bot${path}`, {
		method,
		headers: {
			Authorization: `Bearer ${env("BACKEND_TOKEN")}`,
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(Config.backend.timeoutMs),
	});
}

/**
 * The bot API of the main database, whose answer counts: the game reads bans and grants there. A write is then copied to
 * the backups, which the game reads while the main one is down. Each `Access Tokens/BOT_TOKEN` must equal BACKEND_TOKEN
 */
export async function backendRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
	const [main, ...backups] = Config.backend.urls;
	const res = await send(main, method, path, body).catch((err: unknown) => {
		throw new UserError(`Could not reach the database: ${err instanceof Error ? err.message : String(err)}`);
	});

	if (res.ok && method !== "GET") {
		for (const base of backups) {
			const copy = await send(base, method, path, body).catch((err: unknown) => String(err));
			// a removal from a row the backup does not have is as good as done
			if (typeof copy === "string" || !(copy.ok || copy.status === 404)) {
				console.error(
					`[backend] ${method} ${base}${path} not copied: ${typeof copy === "string" ? copy : copy.status}`,
				);
			}
		}
	}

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
