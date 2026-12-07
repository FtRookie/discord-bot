import { Config } from "@/Config.ts";
import { LogColor, logEvent, when } from "@/discord/Log.ts";
import { closeCommand, knownServers, peekAcks } from "@/game/Acks.ts";
import type { CommandEnvelope } from "@/game/GameCommands.ts";
import { createCommand, getCommand, publishCommand } from "@/game/GameCommands.ts";
import { restartServers } from "@/game/OpenCloud.ts";
import { clearState, getState, PENDING_RESTART, setState } from "@/util/Database.ts";

// in-game warning before a restart, unless the publish names its own; same as the game's
export const defaultRestartText = "A new update is live!";

let restartPending = false;

// test mode must never touch real servers; never throws, so it cannot disrupt the publish poll
export async function announceAndRestart(text: string) {
	if (Config.discord.testMode || restartPending) return;
	restartPending = true;

	// ttl derived from warnMs, so the countdown can't drift from the actual restart. The text carries no
	// duration of its own — the game states the time left, so a replay to a late joiner stays accurate.
	const command = createCommand("restart", {
		ttl: Math.round(Config.restart.warnMs / 1000),
		text,
	});

	// the command enters the log at creation, so a total push failure still reaches servers on their next
	// catch-up poll. Bailing out here would leave a command servers run anyway, with no restart behind it.
	if (!(await pushWithRetry(command))) {
		console.warn("[restart] push failed — servers will pick the command up on their next poll");
		void logEvent("Restart warning push failed", LogColor.Failed, [
			"Servers will pick the warning up on their next poll; the restart still goes ahead.",
		]);
	}

	const restartAt = Date.now() + Config.restart.warnMs;
	writePending({ commandId: command.id, restartAt, text });
	void logEvent("Restart scheduled", LogColor.System, [
		`Players warned in-game; outdated servers restart ${when(restartAt, "R")}.`,
	]);
	scheduleRestart(command.id, Config.restart.warnMs);
}

// same envelope every attempt: a fresh id would warn players once per retry
async function pushWithRetry(command: CommandEnvelope): Promise<boolean> {
	for (let attempt = 1; attempt <= 3; attempt++) {
		try {
			await publishCommand(command);
			return true;
		} catch (err) {
			console.error(`[restart] command push failed (attempt ${attempt}/3):`, err);
			if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 2_000));
		}
	}
	return false;
}

function scheduleRestart(commandId: string, delayMs: number) {
	// halfway, so a reissue still leaves stragglers a real warning rather than a formality
	setTimeout(() => void reissueIfShort(commandId), delayMs / 2);

	setTimeout(() => {
		closeCommand(commandId);
		clearPending();
		restartServers()
			.then(() => {
				console.log("[restart] servers restarted for the new update");
				void logEvent("Servers restarted", LogColor.System, ["Outdated servers restarted for the new update."]);
			})
			.catch((err) => {
				console.error("[restart] failed:", err);
				void logEvent(
					"Server restart failed",
					LogColor.Failed,
					[],
					err instanceof Error ? err.message : String(err),
				);
			})
			.finally(() => {
				restartPending = false;
			});
	}, delayMs);
}

// servers that already ran the command recognise its id and re-acknowledge, repairing a lost acknowledgement.
// Exactly once: a wedged or departed server must not block every future command.
async function reissueIfShort(commandId: string) {
	const acks = peekAcks(commandId);
	const known = knownServers(acks);
	console.log(`[restart] ${acks.length}/${known.size} servers acknowledged`);

	if (known.size <= acks.length) return;

	const command = getCommand(commandId);
	if (!command) return;

	console.warn(`[restart] ${known.size - acks.length} server(s) silent — reissuing once`);
	void logEvent("Restart warning reissued", LogColor.System, [
		`${acks.length}/${known.size} servers acknowledged; sent once more to the rest.`,
	]);
	await publishCommand(command).catch((err) => console.error("[restart] reissue failed:", err));
}

// text is absent from one written before the warning text could change
type PendingRestart = { commandId: string; restartAt: number; text?: string };

function writePending(state: PendingRestart) {
	try {
		setState(PENDING_RESTART, JSON.stringify(state));
	} catch (err) {
		console.error("[restart] could not persist pending restart:", err);
	}
}

function clearPending() {
	clearState(PENDING_RESTART);
}

// players were warned for it, and the publish poll re-seeds on boot, so nothing else would re-detect the rollout
export async function resumePendingRestart() {
	if (Config.discord.testMode) return;

	const stored = getState(PENDING_RESTART);
	if (!stored) return; // nothing pending is the normal case

	let state: PendingRestart;
	try {
		state = JSON.parse(stored) as PendingRestart;
	} catch {
		clearPending(); // unparseable, so it can never resume — drop it rather than trip every boot
		return;
	}

	const remaining = state.restartAt - Date.now();
	if (remaining > 0) {
		console.log(`[restart] resuming pending restart in ${Math.round(remaining / 1000)}s`);
		restartPending = true;
		scheduleRestart(state.commandId, remaining);
		return;
	}

	// overdue: the window expired while the bot was down and players have joined since, so the original
	// countdown means nothing to them — warn from scratch rather than restart into an unwarned shutdown
	console.warn("[restart] pending restart was overdue — re-warning with a fresh window");
	clearPending();
	await announceAndRestart(state.text ?? defaultRestartText);
}
