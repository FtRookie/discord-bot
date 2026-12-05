import * as dns from "node:dns";
import { decode as decodeWebp } from "@jsquash/webp";
import { InteractionContextType } from "discord.js";
import { imageSize } from "image-size";
import * as ipaddr from "ipaddr.js";
import { Jimp } from "jimp";
import { Config } from "../../../Config.ts";
import { Can, Perms } from "../../../discord/Permissions.ts";
import { UserError } from "../../../util/Errors.ts";
import { Image } from "../../../util/Image.ts";
import { PixelRateLimit } from "../../../util/PixelRateLimit.ts";
import { WarpRequest, type WarpResponse, WarpTooLarge, WarpUnavailable } from "../../../util/Warp.ts";
import { Command } from "../../Command.ts";

export const Pixerialize = new Command({
	name: "pixerialize",
	description: "Generate a 384 or 1536 character hex string from an image (attachment or link)",
	contexts: InteractionContextType.Guild,
	permissions: Perms.None,
	ephemeral: true,
	options: {
		image: {
			attachment: {
				description: "The image to convert (PNG, JPEG, WebP, …)",
			},
		},
		url: {
			string: {
				description: "…or a direct link to an image",
			},
		},
		size: {
			integer: {
				description: "Grid edge length. Default: 16",
				choices: {
					"8x8": 8,
					"16x16": 16,
				},
			},
		},
	},
	async execute(interaction) {
		if (!Can(interaction.user.id, Perms.Unlimited)) PixelRateLimit(interaction.user.id, false);

		const attachment = interaction.options.getAttachment("image");
		const link = interaction.options.getString("url");
		const side = interaction.options.getInteger("size") ?? 16;

		const source = attachment?.url ?? link;
		if (!source || (attachment && link)) throw new UserError("Provide exactly one of `image` or `url`.");

		if (attachment) {
			if (!attachment.contentType?.startsWith("image/")) throw new UserError("That attachment isn't an image.");
			if (attachment.size > Config.pixel.maxUploadBytes) throw new UserError(tooLargeMessage());
		}

		const bytes = await download(source);

		// checked from the header *before* decoding, so an over-large image never gets to allocate
		const declared = imageDimensions(bytes);
		if (declared.width * declared.height > Config.pixel.maxSourcePixels)
			throw new UserError("That image has too many pixels to process.");

		const { data, width, height } = await decodeToRgba(bytes);
		if (width * height > Config.pixel.maxSourcePixels)
			throw new UserError("That image has too many pixels to process.");

		const rgb = Image.downsample(data, width, height, side);
		const hex = Buffer.from(rgb).toString("hex");

		await interaction.editReply({
			content: `${side}x${side} · ${hex.length} chars — paste into \`/render\`:\n\`\`\`\n${hex}\n\`\`\``,
			allowedMentions: { parse: [] },
		});
	},
});

function tooLargeMessage(): string {
	return `That image is too large (max ${Math.floor(Config.pixel.maxUploadBytes / 1024 / 1024)} MB).`;
}

function imageDimensions(bytes: Buffer): { width: number; height: number } {
	let width: number | undefined;
	let height: number | undefined;
	try {
		({ width, height } = imageSize(bytes));
	} catch {
		throw new UserError("Couldn't read that image — is it a valid PNG, JPEG, GIF, BMP, TIFF, or WebP?");
	}
	if (!width || !height) throw new UserError("Couldn't read that image's dimensions.");
	return { width, height };
}

function isWebp(bytes: Buffer): boolean {
	return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

async function decodeToRgba(bytes: Buffer): Promise<{ data: Uint8Array; width: number; height: number }> {
	if (isWebp(bytes)) {
		// Jimp can't decode WebP
		const tight = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
		const image = await decodeWebp(tight).catch(() => {
			throw new UserError("Couldn't read that WebP image.");
		});
		return {
			data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength),
			width: image.width,
			height: image.height,
		};
	}
	const decoded = await Jimp.read(bytes).catch(() => {
		throw new UserError("Couldn't read that image — is it a valid PNG, JPEG, GIF, BMP, TIFF, or WebP?");
	});
	return decoded.bitmap;
}

// returned IP is the one tunneled to, so no DNS-rebinding window between check and fetch
async function resolvePublic(hostname: string): Promise<string> {
	const addresses = await dns.promises.lookup(hostname, { all: true });
	const blocked = addresses.find((a) => ipaddr.process(a.address).range() !== "unicast");
	if (blocked) throw new Error(`Blocked non-public address: ${blocked.address}`);
	const first = addresses[0];
	if (!first) throw new Error("Host did not resolve.");
	return first.address;
}

// scheme only; IP-level SSRF filtering is in resolvePublic
function requireHttpUrl(raw: string): URL {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new UserError("That doesn't look like a valid URL.");
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new UserError("Image links must start with http:// or https://.");
	}
	return url;
}

const UNREACHABLE = "Couldn't fetch that link — it timed out, was unreachable, or points to a blocked host.";

// through WARP so the link's owner never sees the host's address
async function requestOnce(url: URL): Promise<WarpResponse> {
	const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1"); // IPv6 literals keep their brackets in URL
	try {
		return await WarpRequest(url, await resolvePublic(hostname), { signal: AbortSignal.timeout(10_000) });
	} catch (err) {
		if (err instanceof WarpUnavailable) throw err; // logged, generic reply; not blamed on the user's link
		throw new UserError(UNREACHABLE);
	}
}

async function readCapped(res: WarpResponse, cap: number): Promise<Buffer> {
	try {
		return await res.body(cap); // capped while streaming; Content-Length can lie
	} catch (err) {
		throw new UserError(err instanceof WarpTooLarge ? tooLargeMessage() : "The image download failed midway.");
	}
}

async function download(rawUrl: string): Promise<Buffer> {
	const cap = Config.pixel.maxUploadBytes;
	let url = requireHttpUrl(rawUrl);

	for (let hop = 0; hop <= 4; hop++) {
		const res = await requestOnce(url);
		const location = res.headers.get("location");

		if (res.status >= 300 && res.status < 400 && location) {
			res.close();
			url = requireHttpUrl(new URL(location, url).toString()); // followed manually to re-check each hop's scheme
			continue;
		}
		if (res.status !== 200) {
			res.close();
			throw new UserError(`Couldn't fetch that link (HTTP ${res.status}).`);
		}
		const type = res.headers.get("content-type");
		if (type && !/^\s*image\//i.test(type)) {
			res.close();
			throw new UserError("That link isn't an image.");
		}
		return await readCapped(res, cap);
	}
	throw new UserError("That link redirects too many times.");
}
