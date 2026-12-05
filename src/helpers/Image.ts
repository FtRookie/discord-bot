// Dependency-light pixel-grid helpers shared by /render and /pixerialize.

import { deflateSync, inflateSync } from "node:zlib";

export namespace Image {
	/** Nearest-neighbor upscale so pixels stay crisp instead of blurring. */
	export function upscale(rgba: Uint8Array, side: number, scale: number): { data: Uint8Array; size: number } {
		const size = side * scale;
		const data = new Uint8Array(size * size * 4);
		for (let y = 0; y < size; y++) {
			const sy = (y / scale) | 0;
			for (let x = 0; x < size; x++) {
				const s = (sy * side + ((x / scale) | 0)) * 4;
				data.set(rgba.subarray(s, s + 4), (y * size + x) * 4);
			}
		}
		return { data, size };
	}

	/**
	 * Box-average an RGBA image down to a side×side grid, dropping alpha to RRGGBB. Averaging every source
	 * pixel in a cell rather than point-sampling round-trips upscale()'s output exactly, and the average is
	 * alpha-weighted so transparent regions don't bleed toward black. A fully transparent cell resolves to
	 * black, matching /render's opaque grids.
	 */
	export function downsample(rgba: Uint8Array, width: number, height: number, side: number): Uint8Array {
		const out = new Uint8Array(side * side * 3);
		for (let gy = 0; gy < side; gy++) {
			const y0 = Math.floor((gy * height) / side);
			const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / side));
			for (let gx = 0; gx < side; gx++) {
				const x0 = Math.floor((gx * width) / side);
				const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / side));
				let r = 0,
					g = 0,
					b = 0,
					aw = 0;
				for (let y = y0; y < y1; y++) {
					for (let x = x0; x < x1; x++) {
						const o = (y * width + x) * 4;
						const a = rgba[o + 3] ?? 0;
						r += (rgba[o] ?? 0) * a;
						g += (rgba[o + 1] ?? 0) * a;
						b += (rgba[o + 2] ?? 0) * a;
						aw += a;
					}
				}
				const o = (gy * side + gx) * 3;
				if (aw > 0) {
					out[o] = Math.round(r / aw);
					out[o + 1] = Math.round(g / aw);
					out[o + 2] = Math.round(b / aw);
				}
			}
		}
		return out;
	}

	// minimal PNG encoder (8-bit RGBA), node:zlib only

	const crcTable = Array.from({ length: 256 }, (_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});

	function crc32(buf: Buffer): number {
		let c = 0xffffffff;
		for (const b of buf) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	}

	function chunk(type: string, data: Buffer): Buffer {
		const out = Buffer.alloc(data.length + 12);
		out.writeUInt32BE(data.length, 0);
		out.write(type, 4, "ascii");
		data.copy(out, 8);
		out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
		return out;
	}

	export function encodePng(rgba: Uint8Array, width: number, height: number): Buffer {
		const ihdr = Buffer.alloc(13);
		ihdr.writeUInt32BE(width, 0);
		ihdr.writeUInt32BE(height, 4);
		ihdr[8] = 8; // bit depth
		ihdr[9] = 6; // color type: RGBA (10-12 stay 0: default compression/filter/interlace)

		// every scanline is prefixed with a filter-type byte (0 = none), hence the stride + 1
		const stride = width * 4;
		const raw = Buffer.alloc((stride + 1) * height);
		for (let y = 0; y < height; y++) {
			Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
		}

		return Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk("IHDR", ihdr),
			chunk("IDAT", deflateSync(raw)),
			chunk("IEND", Buffer.alloc(0)),
		]);
	}

	/** 8-bit greyscale, grey+alpha, RGB or RGBA, or greyscale under 8 bits, unfiltered or filtered; no palette or interlace */
	export function decodePng(buf: Buffer): { w: number; h: number; rgba: Uint8Array } {
		let at = 8,
			w = 0,
			h = 0,
			depth = 0,
			type = 0;
		const idat: Buffer[] = [];
		while (at < buf.length) {
			const len = buf.readUInt32BE(at);
			const kind = buf.toString("latin1", at + 4, at + 8);
			const data = buf.subarray(at + 8, at + 8 + len);
			if (kind === "IHDR")
				[w, h, depth, type] = [data.readUInt32BE(0), data.readUInt32BE(4), data[8] ?? 0, data[9] ?? 0];
			else if (kind === "IDAT") idat.push(data);
			else if (kind === "IEND") break;
			at += 12 + len;
		}
		const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[type];
		if (!channels) throw new Error(`png colour type ${type}`);
		if (depth !== 8 && !(type === 0 && depth < 8)) throw new Error(`png bit depth ${depth}`);
		const raw = inflateSync(Buffer.concat(idat));
		const stride = Math.ceil((w * channels * depth) / 8);
		const bpp = Math.max(1, (channels * depth) / 8);
		const px = new Uint8Array(h * stride);
		for (let y = 0; y < h; y++) {
			const filter = raw[y * (stride + 1)] ?? 0;
			const src = y * (stride + 1) + 1;
			for (let x = 0; x < stride; x++) {
				const a = x >= bpp ? (px[y * stride + x - bpp] ?? 0) : 0;
				const b = y > 0 ? (px[(y - 1) * stride + x] ?? 0) : 0;
				const c = x >= bpp && y > 0 ? (px[(y - 1) * stride + x - bpp] ?? 0) : 0;
				const v = raw[src + x] ?? 0;
				let out = v;
				if (filter === 1) out = v + a;
				else if (filter === 2) out = v + b;
				else if (filter === 3) out = v + ((a + b) >> 1);
				else if (filter === 4) {
					const p = a + b - c,
						pa = Math.abs(p - a),
						pb = Math.abs(p - b),
						pc = Math.abs(p - c);
					out = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
				}
				px[y * stride + x] = out & 255;
			}
		}
		const rgba = new Uint8Array(w * h * 4);
		if (depth < 8) {
			const max = (1 << depth) - 1;
			for (let y = 0; y < h; y++)
				for (let x = 0; x < w; x++) {
					const bit = x * depth;
					const v = (((px[y * stride + (bit >> 3)] ?? 0) >> (8 - depth - (bit & 7))) & max) * (255 / max);
					rgba.set([v, v, v, 255], (y * w + x) * 4);
				}
			return { w, h, rgba };
		}
		for (let i = 0; i < w * h; i++) {
			const s = px.subarray(i * channels, i * channels + channels);
			const [r, g, b, a] =
				channels === 1
					? [s[0] ?? 0, s[0] ?? 0, s[0] ?? 0, 255]
					: channels === 2
						? [s[0] ?? 0, s[0] ?? 0, s[0] ?? 0, s[1] ?? 0]
						: channels === 3
							? [s[0] ?? 0, s[1] ?? 0, s[2] ?? 0, 255]
							: [s[0] ?? 0, s[1] ?? 0, s[2] ?? 0, s[3] ?? 0];
			rgba.set([r, g, b, a], i * 4);
		}
		return { w, h, rgba };
	}
}
