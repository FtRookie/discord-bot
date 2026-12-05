/** Hits inside the window, and how long until the oldest leaves it */
export type Window = { count: number; retryAfterMs: number };

/** Per-key sliding window: counts hits, callers decide what to do about them */
export class RateWindow {
	// pruned lazily on a key's next hit; bounded by the number of users who have ever run the command
	private readonly hits = new Map<string, number[]>();

	constructor(private readonly windowMs: number) {}

	private live(key: string, now: number): number[] {
		return (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
	}

	private state(recent: number[], now: number): Window {
		const oldest = recent[0];
		// nothing recorded means nothing to wait for; `?? now` here would report a whole window instead
		return {
			count: recent.length,
			retryAfterMs: oldest === undefined ? 0 : Math.max(0, oldest + this.windowMs - now),
		};
	}

	/** Report without recording: a rejected request must not extend the window that rejected it */
	peek(key: string): Window {
		const now = Date.now();
		return this.state(this.live(key, now), now);
	}

	/** Record a hit, then report the window counting it */
	hit(key: string): Window {
		const now = Date.now();
		const recent = this.live(key, now);
		recent.push(now);
		this.hits.set(key, recent);
		return this.state(recent, now);
	}

	/** For callers that reset the window on a breach */
	clear(key: string): void {
		this.hits.delete(key);
	}
}
