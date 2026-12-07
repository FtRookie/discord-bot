import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// a credential, so not in data.db, which is copied and backed up as ordinary data; repo root, gitignored
const file = join(import.meta.dirname, "..", "..", "oauth.json");

export function getRefreshToken(): string | undefined {
	try {
		return (JSON.parse(readFileSync(file, "utf8")) as { refresh_token: string }).refresh_token;
	} catch {
		return process.env.DISCORD_REFRESH_TOKEN; // seed only: Discord rotates it, so it's dead after one startup
	}
}

export function setRefreshToken(token: string): void {
	writeFileSync(file, `${JSON.stringify({ refresh_token: token }, null, 4)}\n`, { mode: 0o600 });
	chmodSync(file, 0o600); // writeFileSync's mode applies only when it creates the file
}
