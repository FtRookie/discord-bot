import { HttpError, shown, UserError } from "@/util/Errors.ts";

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
export async function resolveUser(input: string): Promise<RobloxUser> {
	const query = input.trim().replace(/^@/, "");
	if (/^\d+$/.test(query)) {
		try {
			return await usersFetch<RobloxUser>(`https://users.roblox.com/v1/users/${query}`);
		} catch (err) {
			// only a 404 means no such account; a 429, 5xx or timeout must not tell the moderator the ID is wrong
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
export async function lookupNames(ids: number[]): Promise<Map<number, string>> {
	const users = await lookupUsers(ids);
	return new Map([...users].map(([id, user]) => [id, user.name]));
}

const USERS_PER_CALL = 100;

/** Accounts by ID; a chunk that fails is left out, so the map may come back short */
export async function lookupUsers(ids: number[]): Promise<Map<number, RobloxUser>> {
	const chunks: number[][] = [];
	for (let i = 0; i < ids.length; i += USERS_PER_CALL) chunks.push(ids.slice(i, i + USERS_PER_CALL));
	const pages = await Promise.all(
		chunks.map((userIds) =>
			usersFetch<{ data: RobloxUser[] }>("https://users.roblox.com/v1/users", {
				userIds,
				excludeBannedUsers: false,
			}).catch(() => ({ data: [] })),
		),
	);
	return new Map(pages.flatMap((page) => page.data.map((u) => [u.id, u] as const)));
}

/** When the account was made, or undefined if Roblox can't say right now */
export async function accountCreated(id: number): Promise<number | undefined> {
	const user = await usersFetch<{ created?: string }>(`https://users.roblox.com/v1/users/${id}`).catch(
		() => undefined,
	);
	const at = Date.parse(user?.created ?? "");
	return Number.isNaN(at) ? undefined : at;
}
