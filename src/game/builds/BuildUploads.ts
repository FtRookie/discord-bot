import { gunzipSync } from "node:zlib";
import { Config } from "@/Config.ts";
import { type BuildsUpload, parseBuildsUpload, type UploadedPlot } from "@/game/builds/BuildRender.ts";

// The geometry half of a `builds` command. The command and its acknowledgement travel like every other (Kafka
// and MessagingService out, `game.command_execution` and /ack back); the blocks are far past what a Kafka topic
// or the ack's response string may carry, so the answering server POSTs them to `/ack/<id>/builds`, split into
// `part` 1…`of` so no single request nears Roblox's request size limit.

const MAX_PARTS = 16; // the game sends at most 20,000 blocks at 1,500 a post

type Waiter = { jobIds: Set<string>; done: () => void };
type Received = { of: number; parts: Map<number, BuildsUpload> };
/** A server's upload with its posts put back together; `missing` posts never arrived */
export type ServerBuilds = BuildsUpload & { missing: number };

// commandId → jobId → posts. Only ids a /builds issued are present, so an upload cannot grow this remotely.
const uploads = new Map<string, Map<string, Received>>();
const waiters = new Map<string, Waiter>();
// commandId → the servers waitBuilds was asked for; from then on only their posts are taken
const chosen = new Map<string, Set<string>>();

const complete = (r: Received | undefined) => r !== undefined && r.parts.size === r.of;

// call before publishing: an upload can arrive before the acknowledgement
export function expectBuilds(id: string): void {
	uploads.set(id, new Map());
}

// servers already holding an upload slot, to be chosen first: past the cap, any other was refused
export function heldBuilds(id: string): Set<string> {
	return new Set(uploads.get(id)?.keys());
}

export function dropBuilds(id: string): void {
	uploads.delete(id);
	chosen.delete(id);
	waiters.get(id)?.done();
	waiters.delete(id);
}

export function recordBuilds(
	id: string,
	jobId: string,
	part: number,
	of: number,
	body: Uint8Array,
	encoding: string | null,
): { status: number; reason?: string } {
	const servers = uploads.get(id);
	if (!servers) return { status: 409, reason: "Unknown command" };
	const only = chosen.get(id);
	if (only ? !only.has(jobId) : servers.size >= Config.builds.maxServers && !servers.has(jobId))
		return { status: 429, reason: "Too many" };
	if (!Number.isInteger(of) || of < 1 || of > MAX_PARTS || !Number.isInteger(part) || part < 1 || part > of)
		return { status: 422, reason: "Bad part" };
	const received = servers.get(jobId) ?? { of, parts: new Map() };
	if (received.of !== of) return { status: 422, reason: "Part count changed" };

	let text: string;
	try {
		// Roblox compresses the request body when asked to, and nothing in front of the bot inflates it
		const gzipped = encoding?.includes("gzip") || (body[0] === 0x1f && body[1] === 0x8b);
		const bytes = gzipped ? gunzipSync(body, { maxOutputLength: Config.builds.maxInflatedBytes }) : body;
		text = new TextDecoder().decode(bytes);
	} catch {
		return { status: 413, reason: "Could not inflate within the size cap" };
	}

	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { status: 422, reason: "Not JSON" };
	}
	const upload = parseBuildsUpload(raw);
	if (typeof upload === "string") return { status: 422, reason: upload };

	received.parts.set(part, upload);
	servers.set(jobId, received);
	const blocks = upload.plots.reduce((sum, plot) => sum + plot.blocks.length, 0);
	console.log(`[game] builds ${id} from ${jobId}, ${part}/${of}: ${blocks} blocks on ${upload.plots.length} plots`);
	const waiter = waiters.get(id);
	if (waiter && [...waiter.jobIds].every((j) => complete(servers.get(j)))) waiter.done();
	return { status: 204 };
}

function merge(received: Received): ServerBuilds {
	// a player's saved slots are separate plots with one owner
	const plots = new Map<string, UploadedPlot>();
	let truncated = 0;
	for (const [, post] of [...received.parts].sort(([a], [b]) => a - b)) {
		truncated += post.truncated;
		for (const plot of post.plots) {
			const key = `${plot.ownerId}/${plot.slot ?? ""}`;
			const seen = plots.get(key);
			if (seen)
				seen.blocks.push(...plot.blocks); // a plot can span several posts
			else plots.set(key, { ...plot, blocks: [...plot.blocks] });
		}
	}
	return { plots: [...plots.values()], truncated, missing: received.of - received.parts.size };
}

export async function waitBuilds(id: string, jobIds: string[], timeoutMs: number): Promise<Map<string, ServerBuilds>> {
	const servers = uploads.get(id) ?? new Map<string, Received>();
	chosen.set(id, new Set(jobIds));
	for (const jobId of servers.keys()) if (!chosen.get(id)?.has(jobId)) servers.delete(jobId);
	if (!jobIds.every((j) => complete(servers.get(j)))) {
		await new Promise<void>((resolve) => {
			const timer = setTimeout(finish, timeoutMs);
			function finish() {
				clearTimeout(timer);
				waiters.delete(id);
				resolve();
			}
			waiters.set(id, { jobIds: new Set(jobIds), done: finish });
		});
	}
	return new Map([...servers].map(([jobId, received]) => [jobId, merge(received)]));
}
