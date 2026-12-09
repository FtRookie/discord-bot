import { gunzipSync } from "node:zlib";
import { Config } from "@/Config.ts";
import { type BuildsUpload, parseBuildsUpload, type UploadedPlot } from "@/game/builds/BuildsUpload.ts";

// blocks are too large for a Kafka topic or an ack's response string, so the answering server POSTs them to
// `/ack/<id>/builds` as `part` 1…`of`, keeping each request under Roblox's size limit

const MAX_PARTS = 16; // the game sends at most 20,000 blocks at 1,500 a post

type Waiter = { jobIds: Set<string>; done: () => void };
type Received = { of: number; parts: Map<number, BuildsUpload> };
/** A server's upload with its posts put back together; `missing` posts never arrived */
export type ServerBuilds = BuildsUpload & { missing: number };

// commandId → jobId → posts; only ids a /builds issued, so an upload cannot grow it remotely
const uploads = new Map<string, Map<string, Received>>();
const waiters = new Map<string, Waiter>();
// commandId → the servers waitBuilds was asked for; from then on only their posts are taken
const chosen = new Map<string, Set<string>>();

const complete = (r: Received | undefined) => r !== undefined && r.parts.size === r.of;

/** Call before publishing: an upload can arrive before the acknowledgement */
export function expectBuilds(id: string): void {
	uploads.set(id, new Map());
}

/** Servers already holding an upload slot, to be chosen first: past the cap, any other was refused */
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

// the game fills posts in order, so a plot spanning posts ends one and opens the next; a player's saved slots are
// separate plots with one owner, and games before slot names survived the split send them unnamed
const continues = (last: UploadedPlot | undefined, plot: UploadedPlot) =>
	last !== undefined &&
	last.ownerId === plot.ownerId &&
	last.slot === plot.slot &&
	last.origin.every((v, i) => v === plot.origin[i]);

function merge(received: Received): ServerBuilds {
	const plots: UploadedPlot[] = [];
	let truncated = 0;
	let previous = 0;
	for (const [part, post] of [...received.parts].sort(([a], [b]) => a - b)) {
		truncated += post.truncated;
		for (const [i, plot] of post.plots.entries()) {
			const last = plots.at(-1);
			if (i === 0 && part === previous + 1 && last && continues(last, plot)) last.blocks.push(...plot.blocks);
			else plots.push({ ...plot, blocks: [...plot.blocks] });
		}
		previous = part;
	}
	return { plots, truncated, missing: received.of - received.parts.size };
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
