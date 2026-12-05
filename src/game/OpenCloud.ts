import { Config, env } from "../Config.ts";
import { HttpError, UserError } from "../util/Errors.ts";

// Roblox Open Cloud v2 user-restrictions (game bans):
// https://create.roblox.com/docs/cloud/reference/features/bans-and-blocks

export type GameJoinRestriction = {
	active?: boolean;
	startTime?: string;
	duration?: string; // seconds with an "s" suffix, e.g. "86400s"; absent means permanent
	privateReason?: string;
	displayReason?: string;
	excludeAltAccounts?: boolean;
	inherited?: boolean;
};

export type UserRestriction = {
	path?: string;
	updateTime?: string;
	user?: string;
	gameJoinRestriction?: GameJoinRestriction;
};

export type BanLogEntry = {
	user?: string; // "users/123"
	place?: string; // "places/456", set only when the change was made at place level
	moderator?: { robloxUser?: string; gameServerScript?: unknown };
	createTime?: string;
	active?: boolean;
	startTime?: string;
	duration?: string;
	privateReason?: string;
	displayReason?: string;
	excludeAltAccounts?: boolean;
};

const restrictionsUrl = `https://apis.roblox.com/cloud/v2/universes/${Config.roblox.universeId}/user-restrictions`;

type CloudErrors = {
	action: string; // "request", "publish", "restart" — appears in both failure messages
	scope: string; // which key scope is missing, shown on 401/403
	throttled: string; // shown on 429
};

// raw Response, not JSON: several endpoints answer 200 with an empty body
async function cloudRequest(url: string, init: RequestInit | undefined, errors: CloudErrors): Promise<Response> {
	const res = await fetch(url, {
		...init,
		headers: {
			"x-api-key": env("ROBLOX_API_KEY"),
			...(init?.body ? { "Content-Type": "application/json" } : {}),
		},
		signal: AbortSignal.timeout(20_000),
	});

	if (res.status === 401 || res.status === 403)
		throw new UserError(`Roblox rejected the ${errors.action} (${res.status}) — ${errors.scope}`);
	if (res.status === 429) throw new UserError(errors.throttled);
	if (!res.ok) {
		const detail = await res.text().catch(() => "");
		throw new HttpError(
			res.status,
			`Roblox ${errors.action} responded ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`,
		);
	}

	return res;
}

const restrictionErrors: CloudErrors = {
	action: "request",
	scope: "make sure the API key has read and write permissions for user-restrictions on this universe.",
	throttled: "Slow down! (2 requests per minute per user.)",
};

async function cloudFetch<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await cloudRequest(url, init, restrictionErrors);
	return (await res.json()) as T;
}

export async function getRestriction(userId: number): Promise<UserRestriction | undefined> {
	try {
		return await cloudFetch<UserRestriction>(`${restrictionsUrl}/${userId}`);
	} catch (err) {
		if (err instanceof HttpError && err.status === 404) return undefined; // never restricted, not an error
		throw err;
	}
}

/** Replaced atomically: send every field to keep. */
export function updateRestriction(userId: number, gameJoinRestriction: GameJoinRestriction): Promise<UserRestriction> {
	return cloudFetch<UserRestriction>(`${restrictionsUrl}/${userId}?updateMask=gameJoinRestriction`, {
		method: "PATCH",
		body: JSON.stringify({ gameJoinRestriction }),
	});
}

export function listBanLogs(userId?: number): Promise<{ logs?: BanLogEntry[] }> {
	const params = new URLSearchParams({ maxPageSize: "10" });
	if (userId !== undefined) params.set("filter", `user == 'users/${userId}'`);
	return cloudFetch(`${restrictionsUrl}:listLogs?${params}`);
}

const messagingUrl = `https://apis.roblox.com/cloud/v2/universes/${Config.roblox.universeId}:publishMessage`;

/** In-game MessagingService topic; best-effort, ~1s, may drop. `payload` is JSON-encoded into `message`. */
export async function publishMessage(topic: string, payload: unknown): Promise<void> {
	const message = JSON.stringify(payload);
	// the cap is bytes, not characters: an em-dash is 3 bytes in UTF-8, so .length under-counts
	if (new TextEncoder().encode(message).length > 1024) {
		throw new UserError("That message is too long to publish (1 KiB Open Cloud limit).");
	}
	await cloudRequest(messagingUrl, { method: "POST", body: JSON.stringify({ topic, message }) }, publishErrors);
}

const publishErrors: CloudErrors = {
	action: "publish",
	scope: "the API key needs the `universe-messaging-service:publish` scope for this universe.",
	throttled: "Slow down! Roblox is throttling published messages.",
};

const restartUrl = `https://apis.roblox.com/cloud/v2/universes/${Config.roblox.universeId}:restartServers`;

// servers already on the latest published version are left alone
export async function restartServers(): Promise<void> {
	await cloudRequest(restartUrl, { method: "POST", body: "{}" }, restartErrors);
}

const restartErrors: CloudErrors = {
	action: "restart",
	scope: "the API key needs the `universe:write` scope for this universe.",
	throttled: "Slow down! Roblox is throttling restarts.",
};

/** "<t:…:R>" for when a timed ban ends, if computable. */
export function expiryTimestamp(r: GameJoinRestriction): string | undefined {
	if (!r.duration) return undefined;
	const start = Date.parse(r.startTime ?? "");
	const seconds = Number(r.duration.replace(/s$/, ""));
	if (Number.isNaN(start) || !Number.isFinite(seconds)) return undefined;
	return `<t:${Math.floor(start / 1000) + Math.round(seconds)}:R>`;
}
