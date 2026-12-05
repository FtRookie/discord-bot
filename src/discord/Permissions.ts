import type { Guild, Role } from "discord.js";

/**
 * Sole authority on who may run what: can() checks it before any handler. Discord's default-member gate only
 * hides gated commands in the client. Bits, not a rank ladder, so capabilities don't imply each other.
 */
export const Perms = {
	None: 0,
	Unlimited: 1 << 0, // exempt from rate limits (/render, /pixerialize, /lookup)
	Moderate: 1 << 1, // /ban /kick /unban /banlog /honeypot
	Announce: 1 << 2, // /announce
	Configure: 1 << 3, // /reaction, /reply
	Inspect: 1 << 4, // /servers, /players, /builds
	Owner: 1 << 5, // owner and co-owners; no role is created for it
} as const;

export const ALL_PERMS = Object.values(Perms).reduce((all, bit) => all | bit, 0);

// Discord user ID → the bits they hold. Absent IDs hold nothing, so an unlisted user's whole reach is the
// commands requiring Perms.None.
const userGrants: Record<string, number> = {
	"484529511468236802": ALL_PERMS, // FtRookie
	"384696699576123393": Perms.Moderate | Perms.Announce | Perms.Inspect | Perms.Unlimited, // Samlovebutter
	"615709901292830720": Perms.Moderate | Perms.Inspect | Perms.Unlimited, // No2
};

export function permsOf(userId: string): number {
	return userGrants[userId] ?? 0;
}

/** Holds *every* bit in `required`. Perms.None is held by everyone. */
export function can(userId: string, required: number): boolean {
	return (permsOf(userId) & required) === required;
}

/** Needs Manage Roles, bot's own role above the created one. */
export async function ensureRole(guild: Guild, name: string): Promise<Role | undefined> {
	const existing = guild.roles.cache.find((role) => role.name === name);
	if (existing) return existing;
	return (await guild.roles.create({ name, mentionable: false }).catch(() => undefined)) ?? undefined;
}

// None means "no role" and Owner is the admin-only sentinel; every other flag gets a Discord role
const ROLE_FLAGS = Object.entries(Perms).filter(([name, bit]) => bit !== Perms.None && name !== "Owner");

// roles only for per-role visibility (Server Settings → Integrations) and showing grants; can() reads userGrants
export async function syncPermissionRoles(guild: Guild): Promise<Map<number, string>> {
	const roleForBit = new Map<number, string>(); // bit → roleId
	for (const [name, bit] of ROLE_FLAGS) {
		// matched by name, reused across restarts
		const existing = guild.roles.cache.find((role) => role.name === name);
		const role = existing ?? (await guild.roles.create({ name, mentionable: false }).catch(() => null));
		if (role) roleForBit.set(bit, role.id);
	}

	// listed users only: sweeping every member for a stray role needs the privileged Guild Members intent
	for (const [userId, bits] of Object.entries(userGrants)) {
		const member = await guild.members.fetch(userId).catch(() => null);
		if (!member) continue;
		for (const [bit, roleId] of roleForBit) {
			const shouldHave = (bits & bit) === bit;
			const has = member.roles.cache.has(roleId);
			if (shouldHave && !has) await member.roles.add(roleId).catch(() => {});
			else if (!shouldHave && has) await member.roles.remove(roleId).catch(() => {});
		}
	}

	return roleForBit;
}

// held once claimed or linked; both the re-run guard and the visibility deny key off it, so one role does both
export const LUA_VERIFIED_ROLE = "Verified";
