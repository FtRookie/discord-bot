import { InteractionContextType } from "discord.js";
import { Config } from "@/Config.ts";
import { Command, userOption } from "@/command/Command.ts";
import { when } from "@/discord/Log.ts";
import { paginate } from "@/discord/Paginate.ts";
import { Perms } from "@/discord/Permissions.ts";
import { detectAlts, type Suspect } from "@/game/AltDetect.ts";
import { activeBans, bansSyncedAt, syncBans } from "@/game/BannedUsers.ts";
import { scanBuilds } from "@/game/LagMachines.ts";
import { playersSince } from "@/game/PlayerSessions.ts";
import { lookupNames, lookupUsers, type RobloxUser, resolveUser } from "@/game/RobloxUsers.ts";
import { UserError } from "@/util/Errors.ts";

const MIN_SCAN_SCORE = 30;
const PAGE_CHARS = 1900;

const account = (user: RobloxUser) => `**${user.name}** (\`${user.id}\`)`;

function block(s: Suspect): string {
	const clues = s.clues.map((c) => `> ${c.text} (${c.weight > 0 ? "+" : ""}${c.weight})`);
	return `${account(s.user)} → banned ${account(s.banned)} · **${s.score}**\n${clues.join("\n")}`;
}

function pages(head: string, blocks: string[]): string[] {
	const out: string[] = [];
	let page = head;
	for (const b of blocks) {
		if (page.length + b.length + 2 > PAGE_CHARS) {
			out.push(page);
			page = head;
		}
		page += `\n\n${b}`;
	}
	out.push(page);
	return out;
}

async function lagReport(target: string | undefined): Promise<string[]> {
	const { servers, answered } = await scanBuilds(target);
	if (answered === 0) throw new UserError(target ? `\`${target}\` didn't answer.` : "No server answered.");

	const plots = servers.flatMap((server) => (server.plots ?? []).map((machine) => ({ server, machine })));
	const names = await lookupNames([...new Set(plots.map((p) => p.machine.plot.ownerId))]);
	const { minScore } = Config.alerts.lagMachine;
	const lines = plots
		.sort((a, b) => b.machine.score - a.machine.score)
		.map(({ server, machine }) => {
			const { plot, score, count, kind, kinds } = machine;
			const flag = score >= minScore ? "🚩 " : "";
			const heaviest = count > 0 ? `${count} ${kind}` : "nothing weighted";
			const quiet = server.kind && server.kind !== "public" ? ` · ${server.kind}, the alert skips it` : "";
			return (
				`${flag}**${Math.round(score)}** · __${names.get(plot.ownerId) ?? "?"}__ (\`${plot.ownerId}\`) · ` +
				`${heaviest} of ${plot.blocks.length} blocks, ${kinds} kinds\n-# \`${server.jobId}\`${quiet}`
			);
		});

	const flagged = plots.filter((p) => p.machine.score >= minScore).length;
	const missing = servers.filter((s) => !s.plots).length;
	const head =
		`Scored ${plots.length} builds on ${servers.length - missing} server(s): ${flagged} at or over ${minScore}.` +
		(missing > 0 ? `\n-# ${missing} server(s) said yes but sent no upload, past the upload cap or too slow.` : "") +
		"\n-# A server's alert also skips it under 2 players. Render one with /builds target:<JobId> player:<id>.";
	return pages(head, lines);
}

export const Detect = new Command({
	name: "detect",
	description: "Find accounts that look like alts of banned players, or with lag, builds that look like lag machines",
	permissions: Perms.Moderate,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		player: userOption({ description: "Check one account. Default: everyone seen recently", required: false }),
		days: {
			integer: {
				description: "Without a player: who was in game this many days back. Default: 7",
				min: 1,
				max: 90,
			},
		},
		lag: { bool: { description: "Instead: score every build in game for lag machines, flagged or not" } },
		target: { string: { description: "With lag: only this server's JobId (from /servers)", maxLength: 64 } },
	},
	async execute(interaction) {
		if (interaction.options.getBoolean("lag")) {
			await paginate(interaction, await lagReport(interaction.options.getString("target") ?? undefined));
			return;
		}

		let stale = "";
		try {
			await syncBans();
		} catch (err) {
			if (bansSyncedAt() === undefined) throw err;
			stale = " Couldn't refresh it just now.";
		}
		const banned = activeBans();
		if (banned.length === 0) throw new UserError("No one is banned in the game right now.");
		const bannedIds = new Set(banned.map((b) => b.userId));
		const synced = bansSyncedAt();
		const foot = `-# Clues, not proof: check before acting. Ban list from ${synced ? when(synced, "R") : "never"}.${stale}`;

		const input = interaction.options.getString("player");
		if (input) {
			const user = await resolveUser(input);
			const suspects = await detectAlts([user], banned);
			const self = bannedIds.has(user.id) ? `\n${account(user)} is banned.` : "";
			const head = suspects.length
				? `${account(user)} against ${banned.length} banned accounts:${self}\n${foot}`
				: `Nothing ties ${account(user)} to any of ${banned.length} banned accounts.${self}\n${foot}`;
			await paginate(interaction, pages(head, suspects.map(block)));
			return;
		}

		const days = interaction.options.getInteger("days") ?? 7;
		const ids = playersSince(Date.now() - days * 24 * 60 * 60 * 1000).filter((id) => !bannedIds.has(id));
		const found = await lookupUsers(ids);
		const users = ids.map((id) => found.get(id) ?? { id, name: String(id), displayName: "" });
		const all = await detectAlts(users, banned);
		const best = new Map<number, Suspect>();
		for (const s of all) if (s.score >= MIN_SCAN_SCORE && !best.has(s.user.id)) best.set(s.user.id, s);
		const head =
			`Checked ${users.length} players seen in the last ${days} days against ${banned.length} banned accounts: ` +
			`${best.size} worth a look.\n${foot}`;
		await paginate(interaction, pages(head, [...best.values()].map(block)));
	},
});
