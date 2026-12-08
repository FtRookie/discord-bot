import { EmbedBuilder, InteractionContextType } from "discord.js";
import { Command, userOption } from "@/command/Command.ts";
import { when } from "@/discord/Log.ts";
import { Perms } from "@/discord/Permissions.ts";
import { historyStart, minutesByHour, type Session, sessionsOf } from "@/game/PlayerSessions.ts";
import { resolveUser } from "@/game/RobloxUsers.ts";

const BAR_WIDTH = 20;
const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
const RECENT = 15;

const duration = (minutes: number) => {
	const m = Math.round(minutes);
	return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

const bar = (value: number, max: number) => {
	const eighths = max > 0 ? Math.round((value / max) * BAR_WIDTH * 8) : 0;
	return "█".repeat(Math.floor(eighths / 8)) + (EIGHTHS[eighths % 8] ?? "");
};

const zone = (offset: number) => (offset === 0 ? "UTC" : `UTC${offset > 0 ? "+" : "−"}${Math.abs(offset)}`);

/** Minutes online per hour of day as an aligned bar chart */
export function hourChart(hours: number[], offset: number): EmbedBuilder {
	const max = Math.max(...hours);
	const lines = hours.map((m, h) =>
		`${String(h).padStart(2, "0")} ${bar(m, max).padEnd(BAR_WIDTH)} ${m > 0 ? duration(m) : ""}`.trimEnd(),
	);
	return new EmbedBuilder()
		.setTitle(`Online by hour of day (${zone(offset)})`)
		.setDescription(`\`\`\`\n${lines.join("\n")}\n\`\`\``);
}

function recent(sessions: Session[]): EmbedBuilder {
	const lines = sessions
		.slice(-RECENT)
		.reverse()
		.map((s) =>
			s.open
				? `${when(s.start)} → on now? · ${duration((s.end - s.start) / 60_000)} so far`
				: `${when(s.start)} → ${when(s.end, "t")} · ${duration((s.end - s.start) / 60_000)}`,
		);
	return new EmbedBuilder()
		.setTitle(`Recent sessions${sessions.length > RECENT ? ` (newest ${RECENT})` : ""}`)
		.setDescription(lines.join("\n"))
		.setFooter({ text: "Times shown in your own time zone" });
}

export const JoinHistory = new Command({
	name: "joinhistory",
	description: "What time of day a player is on, from their joins and leaves",
	permissions: Perms.Inspect,
	contexts: InteractionContextType.Guild,
	ephemeral: true,
	options: {
		player: userOption(),
		days: { integer: { description: "How far back to look. Default: 30", min: 1, max: 365 } },
		utc_offset: {
			integer: {
				description: "Hours from UTC for the hour-of-day chart, e.g. -5 or 2. Default: 0",
				min: -12,
				max: 14,
			},
		},
	},
	async execute(interaction) {
		const player = await resolveUser(interaction.options.getString("player", true));
		const days = interaction.options.getInteger("days") ?? 30;
		const offset = interaction.options.getInteger("utc_offset") ?? 0;
		const now = Date.now();
		const from = now - days * 24 * 60 * 60 * 1000;

		const sessions = sessionsOf(player.id, from, now).map((s) => ({ ...s, start: Math.max(s.start, from) }));
		const start = historyStart();
		const coverage =
			start === undefined
				? "-# No join history recorded yet."
				: start > from
					? `-# History only goes back to ${when(start)}.`
					: "";
		const heading = `**${player.name}** (\`${player.id}\`) · last ${days} day(s)`;

		if (sessions.length === 0) {
			await interaction.editReply({
				content: [heading, "No sessions in that time.", coverage].filter(Boolean).join("\n"),
				allowedMentions: { parse: [] },
			});
			return;
		}

		const total = sessions.reduce((sum, s) => sum + (s.end - s.start) / 60_000, 0);
		await interaction.editReply({
			content: [heading, `${sessions.length} session(s), ${duration(total)} in total`, coverage]
				.filter(Boolean)
				.join("\n"),
			embeds: [hourChart(minutesByHour(sessions, offset), offset), recent(sessions)],
			allowedMentions: { parse: [] },
		});
	},
});
