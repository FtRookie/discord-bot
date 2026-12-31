// One-off, on the bot's box: puts every soft ban still in force into both databases. The ones from before 2026-12-25 are only
// in the backup, and later ones only in the main database. Changes nothing without --apply
import { getPlayerBan, refreshPlayer, setPlayerBan } from "../src/game/Grants.ts";
import { softBanLog } from "../src/game/SoftBans.ts";

const apply = process.argv.includes("--apply");

const seen = new Set<number>();
for (const { userId, banned, expiresAt, displayReason = "" } of softBanLog(undefined, 100_000)) {
	if (seen.has(userId)) continue;
	seen.add(userId); // newest first, so this is the one that counts
	if (!banned || (expiresAt !== undefined && expiresAt <= Date.now())) continue;

	const here = (await getPlayerBan(userId)) !== false;
	const until = expiresAt === undefined ? "forever" : new Date(expiresAt).toISOString();
	console.log(`${userId} until ${until}, ${here ? "in" : "missing from"} the main database: ${displayReason}`);
	if (!apply) continue;

	await setPlayerBan(userId, {
		reason: displayReason,
		...(expiresAt !== undefined ? { until: expiresAt } : {}),
		soft: true,
	});
	await refreshPlayer(userId);
}
console.log(apply ? "done" : "nothing was changed; run with --apply to write them");
process.exit(0);
