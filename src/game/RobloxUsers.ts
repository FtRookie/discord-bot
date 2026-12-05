import { HttpError, shown, UserError } from "../util/Errors.ts";

export type RobloxUser = { id: number; name: string; displayName: string };

async function usersFetch<T>(url: string, body?: unknown): Promise<T> {
	const res = await fetch(url, {
		method: body === undefined ? "GET" : "POST",
		headers: body === undefined ? undefined : { "Content-Type": "application/json" },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(20_000),
	});
	if (!res.ok) throw new HttpError(res.status, `Roblox users API responded ${res.status}`);
	return (await res.json()) as T;
}

/** Numeric user ID or username (leading @ tolerated). */
export async function ResolveUser(input: string): Promise<RobloxUser> {
	const query = input.trim().replace(/^@/, "");
	if (/^\d+$/.test(query)) {
		try {
			return await usersFetch<RobloxUser>(`https://users.roblox.com/v1/users/${query}`);
		} catch (err) {
			// only a definite 404 means no such account; a 429/5xx/timeout must surface as a failure rather
			// than convince the moderator the ID is wrong
			if (err instanceof HttpError && err.status === 404) {
				throw new UserError(`No Roblox user with ID ${shown(query)}.`);
			}
			throw err;
		}
	}
	const { data } = await usersFetch<{ data: RobloxUser[] }>("https://users.roblox.com/v1/usernames/users", {
		usernames: [query],
		excludeBannedUsers: false,
	});
	const user = data[0];
	if (!user) throw new UserError(`No Roblox user named "${shown(query)}".`);
	return user;
}

/** Names are cosmetic; on lookup failure fall back to raw IDs. */
export async function LookupNames(ids: number[]): Promise<Map<number, string>> {
	if (ids.length === 0) return new Map();
	try {
		const { data } = await usersFetch<{ data: RobloxUser[] }>("https://users.roblox.com/v1/users", {
			userIds: ids,
			excludeBannedUsers: false,
		});
		return new Map(data.map((u) => [u.id, u.name]));
	} catch {
		return new Map();
	}
}
