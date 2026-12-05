import { ApplicationCommandPermissionType, type Guild } from "discord.js";
import { env } from "../Config.ts";
import type { Command } from "../command/Command.ts";
import { Perms } from "./Permissions.ts";
import { getRefreshToken, setRefreshToken } from "./RefreshToken.ts";

const TOKEN_URL = "https://discord.com/api/oauth2/token";

async function accessToken(clientId: string): Promise<string | null> {
	const refresh = getRefreshToken();
	if (!refresh) return null; // never authorized, so the bot skips setting command permissions

	const res = await fetch(TOKEN_URL, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: clientId,
			client_secret: env("DISCORD_CLIENT_SECRET"),
			grant_type: "refresh_token",
			refresh_token: refresh,
		}),
		signal: AbortSignal.timeout(20_000),
	}).catch(() => null);

	if (!res?.ok) {
		console.error(`[oauth] token refresh failed: ${res?.status ?? "network error"} ${(await res?.text()) ?? ""}`);
		return null;
	}
	const data = (await res.json()) as { access_token: string; refresh_token: string };
	// Discord rotates the refresh token per exchange and rejects the spent one (invalid_grant)
	setRefreshToken(data.refresh_token);
	return data.access_token;
}

// the overrides otherwise set by hand in Server Settings → Integrations; no-op until `bun run authorize`
export async function syncCommandPermissions(
	guild: Guild,
	commands: Command[],
	roleForBit: Map<number, string>,
): Promise<void> {
	const app = guild.client.application;
	if (!app) return;
	const token = await accessToken(app.id);
	if (!token) return;

	const registered = await app.commands.fetch();
	const idByName = new Map(registered.map((command) => [command.name, command.id]));

	for (const command of commands) {
		const commandId = idByName.get(command.data.name);
		if (!commandId) continue;

		// any one role of a multi-bit command sees it; can() still enforces the full set, so visibility only
		const permissions =
			command.permissions === Perms.None
				? []
				: [...roleForBit]
						.filter(([bit]) => (command.permissions & bit) === bit)
						.map(([, roleId]) => ({
							id: roleId,
							type: ApplicationCommandPermissionType.Role,
							permission: true,
						}));

		// a one-shot command hides behind the role it hands out, so holders stop seeing it entirely
		if (command.hiddenFromRole) {
			const role = guild.roles.cache.find((r) => r.name === command.hiddenFromRole);
			if (role) {
				permissions.push({ id: role.id, type: ApplicationCommandPermissionType.Role, permission: false });
			}
		}

		if (permissions.length === 0) continue;

		await guild.commands.permissions
			.set({ command: commandId, token, permissions })
			.catch((err: unknown) => console.error(`[oauth] /${command.data.name} permissions failed:`, err));
	}
}
