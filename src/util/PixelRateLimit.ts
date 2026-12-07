import { Config } from "@/Config.ts";
import { UserError } from "@/util/Errors.ts";
import { RateWindow } from "@/util/RateLimit.ts";

// keyed per user AND mode, so the public and private allowances drain independently
const renders = new RateWindow(Config.pixel.windowMs);

/** Throws past the per-minute allowance for the chosen mode. */
export function pixelRateLimit(userId: string, visible: boolean): void {
	const key = `${userId}:${visible ? "visible" : "ephemeral"}`;
	const max = visible ? Config.pixel.maxVisible : Config.pixel.maxEphemeral;
	const { count, retryAfterMs } = renders.peek(key);
	if (count >= max) {
		const wait = Math.ceil(retryAfterMs / 1000);
		throw new UserError(
			`Slow down — ${max} ${visible ? "public" : "private"} image${max === 1 ? "" : "s"} per minute. Try again in ${wait}s.`,
		);
	}
	renders.hit(key);
}
