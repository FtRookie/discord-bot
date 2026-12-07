type Window = { count: number; retryAfterMs: number };

/** Per-key sliding window: counts hits, callers decide what to do about them */
export class RateWindow {
	private readonly hits = new Map<string, number[]>(); // pruned only on a key's next hit

	constructor(private readonly windowMs: number) {}

	private live(key: string, now: number): number[] {
		return (this.hits.get(key) ?? []).filter((at) => at > now - this.windowMs);
	}

	private state(recent: number[], now: number): Window {
		const oldest = recent[0];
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

	clear(key: string): void {
		this.hits.delete(key);
	}
}
