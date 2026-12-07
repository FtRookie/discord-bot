import { shown, UserError } from "@/util/Errors.ts";

const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };

const MAX_DURATION_SECONDS = 315_576_000_000; // API bound, 10,000 years

/** `orElse` ends the error's list of accepted forms, for a caller that also takes something else. */
export function parseDurationSeconds(input: string, orElse = ""): number {
	const compact = input.trim().toLowerCase().replace(/\s+/g, "");
	if (!/^(\d+[smhdw])+$/.test(compact)) {
		throw new UserError(
			`Invalid duration "${shown(input)}" — use forms like \`30m\`, \`12h\`, \`7d\`, \`1w2d\`${orElse}.`,
		);
	}
	let seconds = 0;
	for (const [, count, unit] of compact.matchAll(/(\d+)([smhdw])/g)) {
		seconds += Number(count) * (UNIT_SECONDS[unit ?? ""] ?? 0);
	}
	if (seconds < 1 || seconds > MAX_DURATION_SECONDS) {
		throw new UserError("Duration must be between 1 second and 10,000 years.");
	}
	return seconds;
}

export function formatDuration(apiDuration: string | undefined): string {
	const total = Number(apiDuration?.replace(/s$/, ""));
	if (!apiDuration || !Number.isFinite(total) || total <= 0) return "permanent";
	const parts: string[] = [];
	let rest = Math.round(total);
	for (const [unit, size] of [
		["w", 604800],
		["d", 86400],
		["h", 3600],
		["m", 60],
		["s", 1],
	] as const) {
		const n = Math.floor(rest / size);
		if (n > 0) {
			parts.push(`${n}${unit}`);
			rest -= n * size;
		}
	}
	return parts.join(" ") || "0s";
}

export function relativeTime(iso: string | undefined): string {
	const ms = Date.parse(iso ?? "");
	return Number.isNaN(ms) ? "" : `<t:${Math.floor(ms / 1000)}:R>`;
}
