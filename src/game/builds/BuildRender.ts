// biome-ignore-all lint/style/noNonNullAssertion: a rasterizer indexing typed arrays and fixed-length tuples in its inner loops, where every index is in range by construction
// Roblox cannot render on a server, so the game uploads each plot's blocks as a save stores them and this rasterizes
// them from the block models the game exported, baked by scripts/bake-build-assets.ts.

import { existsSync, readFileSync } from "node:fs";
import { configValue, textureBlockAsset } from "@/game/builds/AssetImages.ts";
import { isNum, type SaveBlock, type UploadedPlot } from "@/game/builds/BuildsUpload.ts";
import { Image } from "@/util/Image.ts";

const ASSETS = `${import.meta.dir}/../../../assets/builds`;

type Vec = [number, number, number];
type Mesh = { pos: Float32Array; idx: Uint32Array };
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec, b: Vec): Vec => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const norm = (v: Vec): Vec => {
	const l = Math.hypot(...v) || 1;
	return [v[0] / l, v[1] / l, v[2] / l];
};

export type Texture = { w: number; h: number; rgba: Uint8Array };

const textureCache = new Map<string, Texture | undefined>();
function textureOf(assetUri: string): Texture | undefined {
	const id = assetUri.match(/\d+/)?.[0];
	if (!id) return undefined;
	if (!textureCache.has(id)) {
		const file = `${ASSETS}/textures/${id}.png`;
		textureCache.set(id, existsSync(file) ? Image.decodePng(readFileSync(file)) : undefined);
	}
	return textureCache.get(id);
}

const materialData = JSON.parse(readFileSync(`${ASSETS}/materials.json`, "utf8"));
const materialTextures: Record<string, string> = materialData.textures; // Materials.ts Properties[...].id
const materialIds: Record<number, string> = materialData.ids; // Enum.Material.Value → name, as saves carry
// fixme: guessed; the real tiling of Roblox's built-in material textures is not verified
const STUDS_PER_TILE = 8;

// greyscale texture as a brightness multiplier around 1
const materialCache = new Map<string, { tex: Texture; mean: number } | undefined>();
function materialOf(name: string) {
	if (!materialCache.has(name)) {
		const id = materialTextures[name];
		const tex = id ? textureOf(id) : undefined;
		let mean = 0;
		if (tex)
			for (let i = 0; i < tex.w * tex.h; i++)
				mean += (tex.rgba[i * 4]! + tex.rgba[i * 4 + 1]! + tex.rgba[i * 4 + 2]!) / 3;
		materialCache.set(name, tex ? { tex, mean: mean / (tex.w * tex.h) } : undefined);
	}
	return materialCache.get(name);
}

/** Where in `tex.rgba` the texel at (u, v) starts, wrapping */
function texelOf(tex: Texture, u: number, v: number): number {
	const x = Math.min(tex.w - 1, Math.max(0, Math.floor((u - Math.floor(u)) * tex.w)));
	const y = Math.min(tex.h - 1, Math.max(0, Math.floor((v - Math.floor(v)) * tex.h)));
	return (y * tex.w + x) * 4;
}

function sample(tex: Texture, u: number, v: number): [number, number, number, number] {
	const i = texelOf(tex, u, v);
	return [tex.rgba[i]!, tex.rgba[i + 1]!, tex.rgba[i + 2]!, tex.rgba[i + 3]!];
}

// meshes.bin: runs of [u32 vertices, u32 indices, f32 xyz × vertices, u32 × indices]; meshes.json: offsets
const meshIndex: Record<string, number> = JSON.parse(readFileSync(`${ASSETS}/meshes.json`, "utf8"));
const meshBytes = readFileSync(`${ASSETS}/meshes.bin`);
const meshCache = new Map<string, Mesh | null>();
function meshOf(id: string): Mesh | null {
	const num = id.match(/\d+/)?.[0] ?? "";
	if (!meshCache.has(num)) {
		const at = meshIndex[num];
		if (at === undefined) meshCache.set(num, null);
		else {
			const verts = meshBytes.readUInt32LE(at);
			const count = meshBytes.readUInt32LE(at + 4);
			const pos = new Float32Array(verts * 3);
			const idx = new Uint32Array(count);
			for (let i = 0; i < pos.length; i++) pos[i] = meshBytes.readFloatLE(at + 8 + i * 4);
			for (let i = 0; i < count; i++) idx[i] = meshBytes.readUInt32LE(at + 8 + pos.length * 4 + i * 4);
			meshCache.set(num, { pos, idx });
		}
	}
	return meshCache.get(num) ?? null;
}

const quad = (a: number, b: number, c: number, d: number) => [a, b, c, a, c, d];

function box(s: Vec): Mesh {
	const [x, y, z] = s.map((v) => v / 2) as Vec;
	const pos = new Float32Array([-x, -y, -z, x, -y, -z, x, y, -z, -x, y, -z, -x, -y, z, x, -y, z, x, y, z, -x, y, z]);
	const idx = new Uint32Array([
		...quad(0, 1, 2, 3),
		...quad(5, 4, 7, 6),
		...quad(4, 0, 3, 7),
		...quad(1, 5, 6, 2),
		...quad(3, 2, 6, 7),
		...quad(4, 5, 1, 0),
	]);
	return { pos, idx };
}

function wedge(s: Vec): Mesh {
	const [x, y, z] = s.map((v) => v / 2) as Vec;
	// rises toward +Z, vertical face at +Z (measured)
	const pos = new Float32Array([-x, -y, -z, x, -y, -z, x, -y, z, -x, -y, z, -x, y, z, x, y, z]);
	const idx = new Uint32Array([...quad(0, 1, 2, 3), ...quad(3, 2, 5, 4), ...quad(0, 4, 5, 1), 0, 3, 4, 1, 5, 2]);
	return { pos, idx };
}

function cornerWedge(s: Vec): Mesh {
	const [x, y, z] = s.map((v) => v / 2) as Vec;
	// apex above the (+x, -z) corner (measured)
	const pos = new Float32Array([-x, -y, -z, x, -y, -z, x, -y, z, -x, -y, z, x, y, -z]);
	const idx = new Uint32Array([...quad(0, 1, 2, 3), 0, 4, 1, 1, 4, 2, 2, 4, 3, 3, 4, 0]);
	return { pos, idx };
}

function cylinder(s: Vec, segments = 24): Mesh {
	const h = s[0] / 2;
	const r = Math.min(s[1], s[2]) / 2;
	const pos: number[] = [];
	const idx: number[] = [];
	for (let i = 0; i < segments; i++) {
		const t = (i / segments) * Math.PI * 2;
		pos.push(-h, Math.cos(t) * r, Math.sin(t) * r, h, Math.cos(t) * r, Math.sin(t) * r);
	}
	const c0 = pos.length / 3;
	pos.push(-h, 0, 0, h, 0, 0);
	for (let i = 0; i < segments; i++) {
		const j = (i + 1) % segments;
		idx.push(...quad(i * 2, j * 2, j * 2 + 1, i * 2 + 1), c0, j * 2, i * 2, c0 + 1, i * 2 + 1, j * 2 + 1);
	}
	return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}

function ball(s: Vec, rings = 12, segments = 24): Mesh {
	const r = Math.min(...s) / 2;
	const pos: number[] = [];
	const idx: number[] = [];
	for (let i = 0; i <= rings; i++) {
		const p = (i / rings) * Math.PI;
		for (let j = 0; j < segments; j++) {
			const t = (j / segments) * Math.PI * 2;
			pos.push(Math.sin(p) * Math.cos(t) * r, Math.cos(p) * r, Math.sin(p) * Math.sin(t) * r);
		}
	}
	for (let i = 0; i < rings; i++)
		for (let j = 0; j < segments; j++) {
			const a = i * segments + j;
			const b = i * segments + ((j + 1) % segments);
			idx.push(...quad(a, b, b + segments, a + segments));
		}
	return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}

// Roblox centres a mesh's bounds on the part and stretches them to its size
function fitted(mesh: Mesh, s: Vec): Mesh {
	const lo = [Infinity, Infinity, Infinity];
	const hi = [-Infinity, -Infinity, -Infinity];
	for (let i = 0; i < mesh.pos.length; i += 3)
		for (let k = 0; k < 3; k++) {
			lo[k] = Math.min(lo[k] as number, mesh.pos[i + k] as number);
			hi[k] = Math.max(hi[k] as number, mesh.pos[i + k] as number);
		}
	const pos = new Float32Array(mesh.pos.length);
	for (let i = 0; i < pos.length; i += 3)
		for (let k = 0; k < 3; k++) {
			const span = (hi[k] as number) - (lo[k] as number);
			const centre = ((hi[k] as number) + (lo[k] as number)) / 2;
			pos[i + k] = span > 1e-6 ? (((mesh.pos[i + k] as number) - centre) / span) * (s[k] as number) : 0;
		}
	return { pos, idx: mesh.idx };
}

type Prim = { shape: string; cf: number[]; size: Vec };
type UnionData = { size: Vec; initial: Vec; pos: Prim[]; neg: Prim[] };

const primMesh = (p: Prim): Mesh =>
	p.shape === "Cylinder"
		? cylinder(p.size)
		: p.shape === "Ball"
			? ball(p.size)
			: p.shape === "Wedge"
				? wedge(p.size)
				: p.shape === "CornerWedge"
					? cornerWedge(p.size)
					: box(p.size);

const toWorld = (p: Prim, v: Vec): Vec =>
	[0, 1, 2].map((k) => p.cf[k]! + p.cf[3 + k * 3]! * v[0] + p.cf[4 + k * 3]! * v[1] + p.cf[5 + k * 3]! * v[2]) as Vec;
const toLocal = (p: Prim, v: Vec): Vec => {
	const d = [v[0] - p.cf[0]!, v[1] - p.cf[1]!, v[2] - p.cf[2]!];
	return [0, 1, 2].map((j) => p.cf[3 + j]! * d[0]! + p.cf[6 + j]! * d[1]! + p.cf[9 + j]! * d[2]!) as Vec;
};
function inside(p: Prim, v: Vec): boolean {
	const [x, y, z] = toLocal(p, v);
	const [hx, hy, hz] = [p.size[0] / 2, p.size[1] / 2, p.size[2] / 2];
	const e = 1e-4;
	if (Math.abs(x) > hx + e || Math.abs(y) > hy + e || Math.abs(z) > hz + e) return false;
	if (p.shape === "Cylinder") {
		const r = Math.min(hy, hz);
		return y * y + z * z <= r * r + e;
	}
	if (p.shape === "Ball") {
		const r = Math.min(hx, hy, hz);
		return x * x + y * y + z * z <= r * r + e;
	}
	if (p.shape === "Wedge") return y / p.size[1] <= z / p.size[2] + e;
	return true;
}

// the 24 axis-to-axis rotations, identity first, row-major 3x3
const axisRotations: number[][] = (() => {
	const axes: Vec[] = [
		[1, 0, 0],
		[-1, 0, 0],
		[0, 1, 0],
		[0, -1, 0],
		[0, 0, 1],
		[0, 0, -1],
	];
	const out: number[][] = [];
	for (const x of axes)
		for (const y of axes) {
			if (Math.abs(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) > 0.5) continue;
			const z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
			out.push([x[0], y[0], z[0]!, x[1], y[1], z[1]!, x[2], y[2], z[2]!]);
		}
	return out;
})();

// positive surface outside every negative part, plus negative surface inside a positive one (the cut faces)
function unionMesh(u: UnionData, s: Vec): Mesh {
	const tris: Vec[] = [];
	const centroid = (a: Vec, b: Vec, c: Vec): Vec => [
		(a[0] + b[0] + c[0]) / 3,
		(a[1] + b[1] + c[1]) / 3,
		(a[2] + b[2] + c[2]) / 3,
	];
	const emit = (p: Prim, m: Mesh, keep: (c: Vec) => boolean) => {
		for (let i = 0; i < m.idx.length; i += 3) {
			const v = [0, 1, 2].map((k) => {
				const j = m.idx[i + k]! * 3;
				return toWorld(p, [m.pos[j]!, m.pos[j + 1]!, m.pos[j + 2]!]);
			}) as [Vec, Vec, Vec];
			if (keep(centroid(...v))) tris.push(...v);
		}
	};
	for (const p of u.pos) emit(p, primMesh(p), (c) => !u.neg.some((n) => inside(n, c)));
	for (const n of u.neg)
		emit(
			n,
			subdividedBox(n.size, 24),
			(c) => u.pos.some((p) => inside(p, c)) && !u.neg.some((o) => o !== n && inside(o, c)),
		);
	if (tris.length === 0) return box(s);

	const lo: Vec = [Infinity, Infinity, Infinity],
		hi: Vec = [-Infinity, -Infinity, -Infinity];
	for (const v of tris)
		for (let k = 0; k < 3; k++) {
			lo[k] = Math.min(lo[k]!, v[k]!);
			hi[k] = Math.max(hi[k]!, v[k]!);
		}
	const centre = [0, 1, 2].map((k) => (lo[k]! + hi[k]!) / 2) as Vec;
	const ext = [0, 1, 2].map((k) => hi[k]! - lo[k]!) as Vec;

	// the union's own axes are not stored with its parts: take the axis rotation whose box matches InitialSize
	let best = axisRotations[0]!,
		bestErr = Infinity;
	axisRotations.forEach((q, i) => {
		const e = [0, 1, 2].map(
			(r) => Math.abs(q[r * 3]!) * ext[0] + Math.abs(q[r * 3 + 1]!) * ext[1] + Math.abs(q[r * 3 + 2]!) * ext[2],
		);
		const err = Math.hypot(e[0]! - u.initial[0], e[1]! - u.initial[1], e[2]! - u.initial[2]) + (i === 0 ? 0 : 1e-3);
		if (err < bestErr) {
			best = q;
			bestErr = err;
		}
	});
	const e = [0, 1, 2].map(
		(r) =>
			Math.abs(best[r * 3]!) * ext[0] + Math.abs(best[r * 3 + 1]!) * ext[1] + Math.abs(best[r * 3 + 2]!) * ext[2],
	);
	const stretch = [0, 1, 2].map((k) => s[k]! / Math.max(e[k]!, 1e-6));

	const pos = new Float32Array(tris.length * 3);
	tris.forEach((v, i) => {
		const d = [v[0] - centre[0], v[1] - centre[1], v[2] - centre[2]];
		for (let r = 0; r < 3; r++)
			pos[i * 3 + r] = (best[r * 3]! * d[0]! + best[r * 3 + 1]! * d[1]! + best[r * 3 + 2]! * d[2]!) * stretch[r]!;
	});
	return { pos, idx: Uint32Array.from({ length: tris.length }, (_, i) => i) };
}

// as a SpringConstraint draws it: radius to the wire's centre, thickness across the wire
function springMesh(a: Vec, b: Vec, radius: number, coils: number, thickness: number): Mesh {
	const axis = norm(sub(b, a));
	const length = Math.hypot(...sub(b, a));
	const side = norm(Math.abs(axis[1]) < 0.9 ? cross(axis, [0, 1, 0]) : cross(axis, [1, 0, 0]));
	const other = cross(axis, side);
	const steps = Math.max(8, Math.ceil(coils * 32)),
		ring = 8;
	const centre = (t: number): Vec => {
		const ang = t * coils * Math.PI * 2;
		const [c, s] = [Math.cos(ang) * radius, Math.sin(ang) * radius];
		return [0, 1, 2].map((k) => a[k]! + axis[k]! * length * t + side[k]! * c + other[k]! * s) as Vec;
	};
	const pos: number[] = [],
		idx: number[] = [];
	for (let i = 0; i <= steps; i++) {
		const t = i / steps;
		const p = centre(t);
		const tangent = norm(sub(centre(Math.min(1, t + 1e-3)), centre(Math.max(0, t - 1e-3))));
		const n1 = norm(cross(tangent, axis));
		const n2 = cross(tangent, n1);
		for (let j = 0; j < ring; j++) {
			const ang = (j / ring) * Math.PI * 2;
			for (let k = 0; k < 3; k++)
				pos.push(p[k]! + (n1[k]! * Math.cos(ang) + n2[k]! * Math.sin(ang)) * (thickness / 2));
		}
	}
	for (let i = 0; i < steps; i++)
		for (let j = 0; j < ring; j++) {
			const a0 = i * ring + j,
				a1 = i * ring + ((j + 1) % ring);
			idx.push(a0, a1, a1 + ring, a0, a1 + ring, a0 + ring);
		}
	return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}

// visible SpringConstraints from the block models; attachments relative to the pivot
const springs: Record<string, { a0: Vec; a1: Vec; radius: number; coils: number; thickness: number; color: Vec }> = {
	suspensionblock: {
		a0: [0, -0.701, 0],
		a1: [0, 0.699, 0],
		radius: 0.6,
		coils: 3,
		thickness: 0.25,
		color: [91, 93, 105],
	},
};

// faces split n×n so a cut face can follow a curved outline
function subdividedBox(size: Vec, n: number): Mesh {
	const pos: number[] = [],
		idx: number[] = [];
	for (let axis = 0; axis < 3; axis++)
		for (const sign of [-1, 1]) {
			const [ua, va] = [(axis + 1) % 3, (axis + 2) % 3];
			const base = pos.length / 3;
			for (let i = 0; i <= n; i++)
				for (let j = 0; j <= n; j++) {
					const v = [0, 0, 0];
					v[axis] = (sign * size[axis]!) / 2;
					v[ua] = (i / n - 0.5) * size[ua]!;
					v[va] = (j / n - 0.5) * size[va]!;
					pos.push(...v);
				}
			for (let i = 0; i < n; i++)
				for (let j = 0; j < n; j++) {
					const a = base + i * (n + 1) + j,
						b = a + 1,
						c = a + n + 1,
						d = c + 1;
					idx.push(a, c, b, b, c, d);
				}
		}
	return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}

type ModelPart = {
	class: string;
	name: string;
	shape?: string;
	cf: number[];
	size: Vec;
	t: number;
	color: Vec;
	staticColor: boolean;
	keepT: boolean;
	meshId?: string;
	material?: string;
	staticMaterial?: boolean;
	decals?: Decal[];
};

const models: Record<string, ModelPart[]> = JSON.parse(readFileSync(`${ASSETS}/models.json`, "utf8"));
// by part name and size: blocks built from a prefab have no file of their own
const unions: Record<string, UnionData> = JSON.parse(readFileSync(`${ASSETS}/unions.json`, "utf8"));
const shapeKey = (name: string, s: Vec) => `${name}|${s.map((v) => v.toFixed(2)).join(",")}`;
type PlotPart = { cf: number[]; size: Vec; color: Vec; material: string; shape?: string; t?: number; decals?: Decal[] };
// map parts under and around one plot, relative to its BuildingArea centre
const plotGround: { area?: Vec; parts: PlotPart[] } = JSON.parse(readFileSync(`${ASSETS}/plot.json`, "utf8"));

// Rx·Ry·Rz, as CFrame.fromEulerAnglesXYZ (probed)
function eulerXYZ(a: number, b: number, c: number): number[] {
	const [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
	return [
		cb * cc,
		-cb * sc,
		sb,
		ca * sc + sa * sb * cc,
		ca * cc - sa * sb * sc,
		-sa * cb,
		sa * sc - ca * sb * cc,
		sa * cc + ca * sb * sc,
		ca * cb,
	];
}
const mul3 = (m: number[], v: Vec): Vec => [
	(m[0] as number) * v[0] + (m[1] as number) * v[1] + (m[2] as number) * v[2],
	(m[3] as number) * v[0] + (m[4] as number) * v[1] + (m[5] as number) * v[2],
	(m[6] as number) * v[0] + (m[7] as number) * v[1] + (m[8] as number) * v[2],
];
const matmul = (a: number[], b: number[]) => {
	const r: number[] = [];
	for (let i = 0; i < 3; i++)
		for (let j = 0; j < 3; j++) r.push(a[i * 3]! * b[j]! + a[i * 3 + 1]! * b[3 + j]! + a[i * 3 + 2]! * b[6 + j]!);
	return r;
};
const transpose = (m: number[]) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]] as number[];

type Decal = { tex: string; face: string; t: number; color?: Vec; tile?: [number, number]; offset?: [number, number] };
type DecalUse = {
	tex: Texture;
	face: string;
	tint: Vec;
	alpha: number;
	tile?: [number, number];
	offset: [number, number];
};
const decalUse = (list: Decal[] | undefined): DecalUse[] =>
	(list ?? [])
		.filter((d) => d.t < 0.95)
		.map((d) => ({
			tex: textureOf(d.tex)!,
			face: d.face,
			tint: (d.color ?? [255, 255, 255]).map((c) => c / 255) as Vec,
			alpha: 1 - d.t,
			tile: d.tile,
			offset: d.offset ?? [0, 0],
		}))
		.filter((d) => d.tex);

const ALL_FACES = ["Top", "Bottom", "Left", "Right", "Front", "Back"];

// TextureBlock.ts update(): a Decal stretched over each face of its Part, or a Texture tiled at the engine's 2 studs
function textureBlockDecals(block: SaveBlock, images: Map<string, Texture>): DecalUse[] {
	const id = textureBlockAsset(block);
	const tex = id ? images.get(id) : undefined;
	if (!tex) return [];
	const setting = <T>(key: string, kind: string, fallback: T): T => {
		const v = configValue(block, key);
		return typeof v === kind ? (v as T) : fallback;
	};
	const transparency = setting("transparency", "number", 0);
	if (!(transparency < 0.95)) return [];
	const color = configValue(block, "color") as { r?: unknown; g?: unknown; b?: unknown } | undefined;
	const tint = [channel(color?.r, 255) / 255, channel(color?.g, 255) / 255, channel(color?.b, 255) / 255] as Vec;
	const stretch = setting("stretch", "boolean", true);
	const faces = setting("singleFace", "boolean", false) ? ["Front"] : ALL_FACES;
	return faces.map((face) => ({
		tex,
		face,
		tint,
		alpha: 1 - Math.max(0, transparency),
		tile: stretch ? undefined : [2, 2],
		offset: [0, 0],
	}));
}

type Tri = {
	a: Vec;
	b: Vec;
	c: Vec;
	la: Vec;
	lb: Vec;
	lc: Vec;
	na: Vec;
	nb: Vec;
	nc: Vec;
	color: number;
	part: number;
	decalOnly: boolean;
	alpha?: number;
};

// each corner averages the faces sharing its position that bend less than 40° from its own
function smoothNormals(mesh: Mesh): Float32Array {
	const triCount = mesh.idx.length / 3;
	const vert = (i: number): Vec => [mesh.pos[i * 3]!, mesh.pos[i * 3 + 1]!, mesh.pos[i * 3 + 2]!];
	const face: Vec[] = [];
	for (let t = 0; t < triCount; t++) {
		const [a, b, c] = [vert(mesh.idx[t * 3]!), vert(mesh.idx[t * 3 + 1]!), vert(mesh.idx[t * 3 + 2]!)];
		face.push(norm(cross(sub(b, a), sub(c, a))));
	}
	const key = (v: Vec) => `${Math.round(v[0] * 1e3)},${Math.round(v[1] * 1e3)},${Math.round(v[2] * 1e3)}`;
	const groups = new Map<string, number[]>();
	for (let k = 0; k < mesh.idx.length; k++) {
		const id = key(vert(mesh.idx[k]!));
		const g = groups.get(id) ?? [];
		groups.set(id, g);
		g.push(Math.floor(k / 3));
	}
	const crease = Math.cos((40 * Math.PI) / 180);
	const out = new Float32Array(mesh.idx.length * 3);
	for (let k = 0; k < mesh.idx.length; k++) {
		const own = face[Math.floor(k / 3)]!;
		const sum: Vec = [0, 0, 0];
		for (const t of groups.get(key(vert(mesh.idx[k]!)))!) {
			const f = face[t]!;
			if (dot(f, own) < crease) continue;
			sum[0] += f[0];
			sum[1] += f[1];
			sum[2] += f[2];
		}
		const n = norm(sum);
		out.set(n, k * 3);
	}
	return out;
}
// a block's geometry depends only on its kind and size, and a build repeats the same few thousand times
const MAX_SHAPES = 4096;
const shapes = new Map<string, { mesh: Mesh; normals: Float32Array }>();
function shaped(kind: string, size: Vec, make: () => Mesh): { mesh: Mesh; normals: Float32Array } {
	const key = `${kind}|${size.join(",")}`;
	let entry = shapes.get(key);
	if (!entry) {
		if (shapes.size >= MAX_SHAPES) shapes.clear();
		const mesh = make();
		entry = { mesh, normals: smoothNormals(mesh) };
		shapes.set(key, entry);
	}
	return entry;
}

type PartInfo = { size: Vec; material: string; decals: DecalUse[] };
export type RenderStats = { blocks: number; unknown: string[]; offPlot: boolean };

// scl is JSON inside JSON, so a bad one is ignored rather than trusted
function scaleOf(block: SaveBlock): Vec {
	try {
		const s = block.scl ? JSON.parse(block.scl) : undefined;
		if (s && [s.x, s.y, s.z].every((v) => isNum(v) && v > 0 && v < 1e3)) return [s.x, s.y, s.z];
	} catch {}
	return [1, 1, 1];
}

const channel = (v: unknown, fallback: number) => (isNum(v) ? Math.max(0, Math.min(255, Math.round(v))) : fallback);

// measured: a pixel loop written inline in renderPlots runs about 3× slower than the same loop in a function of its own
const hot = (pass: () => void) => pass();

const CAMERA_AZIMUTH = 325; // degrees: looking along the row of plots, the way a player sees them from the road
const MAX_W = 1600;
const MAX_H = 1000;
const OFF_GROUND = 64; // studs: a build whose lowest point is higher than this is flying, not standing on its plot

/** Plots placed relative to the first; a texture block whose asset id is missing from `images` is drawn bare */
export function renderPlots(
	plots: UploadedPlot[],
	images = new Map<string, Texture>(),
): { png: Uint8Array; stats: RenderStats } {
	const tris: Tri[] = [];
	const partInfo: PartInfo[] = [];
	let partId = 0;
	const stats = {
		blocks: 0,
		parts: 0,
		meshes: 0,
		meshFallback: 0,
		unions: 0,
		unionsBuilt: 0,
		springs: 0,
		plotParts: 0,
		offPlot: false,
		missing: new Set<string>(),
	};
	const ref: Vec = plots[0] ? [plots[0].origin[0]!, plots[0].origin[1]!, plots[0].origin[2]!] : [0, 0, 0];

	for (const plot of plots) {
		const triStart = tris.length;
		for (const block of plot.blocks) {
			const parts = models[block.id];
			if (!parts) {
				stats.missing.add(block.id);
				continue;
			}
			stats.blocks++;
			const [px, py, pz, [rx, ry, rz]] = block.loc;
			const R = eulerXYZ(rx, ry, rz);
			const S = scaleOf(block);
			// a block with no saved colour is placed white (BlocksSerializer.serializedBlockToPlaceRequest)
			const col = parseInt((block.col ?? "ffffffff").slice(0, 6), 16);
			const alpha = parseInt((block.col ?? "ffffffff").slice(6, 8) || "ff", 16) / 255;

			const blockMaterial = block.mat !== undefined ? materialIds[block.mat] : undefined;
			for (const p of parts) {
				const decals =
					block.id === "textureblock" && p.name === "Part"
						? textureBlockDecals(block, images)
						: decalUse(p.decals);
				const t = p.keepT ? p.t : 1 - alpha;
				// decals still draw on a part that is itself invisible
				const decalOnly = p.t >= 0.95 || t >= 0.95;
				if (decalOnly && decals.length === 0) continue;

				const rel = p.cf;
				const Rp = [rel[3], rel[4], rel[5], rel[6], rel[7], rel[8], rel[9], rel[10], rel[11]] as number[];
				// SharedBuilding.scale: size by the scale seen in the part's own axes, offset by the scale in the block's
				const local = mul3(transpose(Rp), S).map(Math.abs) as Vec;
				const size: Vec = [p.size[0] * local[0], p.size[1] * local[1], p.size[2] * local[2]];
				const offset: Vec = [(rel[0] as number) * S[0], (rel[1] as number) * S[1], (rel[2] as number) * S[2]];
				const world = matmul(R, Rp);
				const origin = mul3(R, offset).map((v, k) => v + [px, py, pz][k]!) as Vec;

				const shape = p.class === "Part" ? p.shape : p.class;
				const union = p.class === "UnionOperation" ? unions[shapeKey(p.name, p.size)] : undefined;
				const kind =
					p.class === "MeshPart" && p.meshId
						? `mesh ${p.meshId}`
						: union
							? `union ${shapeKey(p.name, p.size)}`
							: (shape ?? "");
				const { mesh, normals } = shaped(kind, size, () => {
					if (p.class === "MeshPart" && p.meshId) {
						const m = meshOf(p.meshId);
						return m ? fitted(m, size) : box(size);
					}
					if (union) return unionMesh(union, size);
					if (shape === "Wedge" || shape === "WedgePart") return wedge(size);
					if (shape === "CornerWedge" || shape === "CornerWedgePart") return cornerWedge(size);
					if (shape === "Cylinder") return cylinder(size);
					if (shape === "Ball") return ball(size);
					return box(size);
				});
				if (p.class === "MeshPart" && p.meshId) {
					if (meshOf(p.meshId)) stats.meshes++;
					else stats.meshFallback++;
				} else if (union) stats.unionsBuilt++;
				else if (p.class === "UnionOperation") stats.unions++;

				const color = p.staticColor ? (p.color[0] << 16) | (p.color[1] << 8) | p.color[2] : col;
				const material =
					!p.staticMaterial && !p.keepT && blockMaterial ? blockMaterial : (p.material ?? "Plastic");
				const id = partId++;
				partInfo[id] = { size, material, decals };
				stats.parts++;
				const v = (i: number): Vec => {
					const w = mul3(world, [
						mesh.pos[i * 3] as number,
						mesh.pos[i * 3 + 1] as number,
						mesh.pos[i * 3 + 2] as number,
					]);
					return [w[0] + origin[0], w[1] + origin[1], w[2] + origin[2]];
				};
				const l = (i: number): Vec => [
					mesh.pos[i * 3] as number,
					mesh.pos[i * 3 + 1] as number,
					mesh.pos[i * 3 + 2] as number,
				];
				const nw = (k: number): Vec =>
					mul3(world, [normals[k * 3]!, normals[k * 3 + 1]!, normals[k * 3 + 2]!]) as Vec;
				for (let i = 0; i < mesh.idx.length; i += 3) {
					const [i0, i1, i2] = [mesh.idx[i] as number, mesh.idx[i + 1] as number, mesh.idx[i + 2] as number];
					tris.push({
						a: v(i0),
						b: v(i1),
						c: v(i2),
						la: l(i0),
						lb: l(i1),
						lc: l(i2),
						na: nw(i),
						nb: nw(i + 1),
						nc: nw(i + 2),
						color,
						part: id,
						decalOnly,
						alpha: 1 - t,
					});
				}
			}

			const spring = springs[block.id];
			if (spring) {
				// SuspensionBlock build-mode `immediate`; the game also snaps the colour to a BrickColor
				const configured = configValue(block, "color") as { r?: unknown; g?: unknown; b?: unknown } | undefined;
				const [cr, cg, cb] = configured
					? [
							channel(configured.r, spring.color[0]),
							channel(configured.g, spring.color[1]),
							channel(configured.b, spring.color[2]),
						]
					: spring.color;
				const scaled = (a: Vec): Vec => [a[0] * S[0], a[1] * S[1], a[2] * S[2]];
				const mesh = springMesh(
					scaled(spring.a0),
					scaled(spring.a1),
					spring.radius * Math.min(S[0], S[2]),
					spring.coils,
					spring.thickness,
				);
				const id = partId++;
				partInfo[id] = { size: [1, 1, 1], material: "SmoothPlastic", decals: [] };
				stats.springs++;
				const at = (i: number): Vec => {
					const w = mul3(R, [mesh.pos[i * 3]!, mesh.pos[i * 3 + 1]!, mesh.pos[i * 3 + 2]!]);
					return [w[0] + px, w[1] + py, w[2] + pz];
				};
				const l = (i: number): Vec => [mesh.pos[i * 3]!, mesh.pos[i * 3 + 1]!, mesh.pos[i * 3 + 2]!];
				const normals = smoothNormals(mesh);
				const nw = (k: number): Vec =>
					mul3(R, [normals[k * 3]!, normals[k * 3 + 1]!, normals[k * 3 + 2]!]) as Vec;
				for (let i = 0; i < mesh.idx.length; i += 3) {
					const [i0, i1, i2] = [mesh.idx[i]!, mesh.idx[i + 1]!, mesh.idx[i + 2]!];
					tris.push({
						a: at(i0),
						b: at(i1),
						c: at(i2),
						la: l(i0),
						lb: l(i1),
						lc: l(i2),
						na: nw(i),
						nb: nw(i + 1),
						nc: nw(i + 2),
						color: (cr << 16) | (cg << 8) | cb,
						part: id,
						decalOnly: false,
					});
				}
			}
		}

		if (tris.length > triStart) {
			let x0 = Infinity,
				x1 = -Infinity,
				y0 = Infinity,
				z0 = Infinity,
				z1 = -Infinity;
			for (let ti = triStart; ti < tris.length; ti++) {
				const t = tris[ti]!;
				for (const p of [t.a, t.b, t.c]) {
					x0 = Math.min(x0, p[0]);
					x1 = Math.max(x1, p[0]);
					y0 = Math.min(y0, p[1]);
					z0 = Math.min(z0, p[2]);
					z1 = Math.max(z1, p[2]);
				}
			}
			// the whole plot and its trim, widened to anything built past its edge
			const [ax, , az] = plotGround.area ?? [256, 1, 128];
			const edge = 8;
			// a build driven or flown off its plot is framed alone, or the empty plot shrinks it to a speck
			const away =
				x1 < -ax / 2 - edge ||
				x0 > ax / 2 + edge ||
				z1 < -az / 2 - edge ||
				z0 > az / 2 + edge ||
				y0 > OFF_GROUND;
			if (away) stats.offPlot = true;
			x0 = Math.min(x0, -ax / 2 - edge);
			x1 = Math.max(x1, ax / 2 + edge);
			z0 = Math.min(z0, -az / 2 - edge);
			z1 = Math.max(z1, az / 2 + edge);
			const region = { lo: [x0, -3, z0] as Vec, hi: [x1, 1, z1] as Vec };
			for (const part of away ? [] : plotGround.parts) {
				const Rw = part.cf.slice(3, 12);
				if (Rw.some((v) => Math.abs(v) > 1e-3 && Math.abs(Math.abs(v) - 1) > 1e-3)) continue;
				const c: Vec = [part.cf[0]!, part.cf[1]!, part.cf[2]!];
				const half = [0, 1, 2].map(
					(k) =>
						(Math.abs(Rw[k * 3]!) * part.size[0] +
							Math.abs(Rw[k * 3 + 1]!) * part.size[1] +
							Math.abs(Rw[k * 3 + 2]!) * part.size[2]) /
						2,
				);
				const lo = [0, 1, 2].map((k) => Math.max(c[k]! - half[k]!, region.lo[k]!));
				const hi = [0, 1, 2].map((k) => Math.min(c[k]! + half[k]!, region.hi[k]!));
				if (lo.some((v, k) => v >= hi[k]!)) continue;
				const wc = [0, 1, 2].map((k) => (lo[k]! + hi[k]!) / 2);
				const wh = [0, 1, 2].map((k) => (hi[k]! - lo[k]!) / 2);
				// the clipped box in the part's own axes
				const size = [0, 1, 2].map(
					(j) =>
						2 * (Math.abs(Rw[j]!) * wh[0]! + Math.abs(Rw[3 + j]!) * wh[1]! + Math.abs(Rw[6 + j]!) * wh[2]!),
				) as Vec;
				const d = [wc[0]! - c[0], wc[1]! - c[1], wc[2]! - c[2]];
				const lc = [0, 1, 2].map((j) => Rw[j]! * d[0]! + Rw[3 + j]! * d[1]! + Rw[6 + j]! * d[2]!) as Vec;
				const { mesh, normals } = shaped(`ground ${part.shape}`, size, () =>
					part.shape === "Wedge" ? wedge(size) : part.shape === "Cylinder" ? cylinder(size) : box(size),
				);
				const decals = decalUse(part.decals);
				const overlay = (part.t ?? 0) >= 0.95;
				if (overlay && decals.length === 0) continue;
				const id = partId++;
				// decals and textures lay out over the whole face, not the clipped piece
				partInfo[id] = { size: part.size, material: part.material, decals };
				const color = (part.color[0] << 16) | (part.color[1] << 8) | part.color[2];
				const l = (i: number): Vec => [
					mesh.pos[i * 3]! + lc[0],
					mesh.pos[i * 3 + 1]! + lc[1],
					mesh.pos[i * 3 + 2]! + lc[2],
				];
				const w = (i: number): Vec => {
					const v = mul3(Rw, l(i));
					return [v[0] + c[0], v[1] + c[1], v[2] + c[2]];
				};
				const nw = (k: number): Vec =>
					mul3(Rw, [normals[k * 3]!, normals[k * 3 + 1]!, normals[k * 3 + 2]!]) as Vec;
				for (let i = 0; i < mesh.idx.length; i += 3) {
					const [i0, i1, i2] = [mesh.idx[i]!, mesh.idx[i + 1]!, mesh.idx[i + 2]!];
					tris.push({
						a: w(i0),
						b: w(i1),
						c: w(i2),
						la: l(i0),
						lb: l(i1),
						lc: l(i2),
						na: nw(i),
						nb: nw(i + 1),
						nc: nw(i + 2),
						color,
						part: id,
						decalOnly: overlay,
					});
				}
				stats.plotParts++;
			}
		}

		// the plot's own frame into the picture's: turned by its BuildingArea, then moved beside the others
		const o = plot.origin;
		const Ro = [o[3]!, o[4]!, o[5]!, o[6]!, o[7]!, o[8]!, o[9]!, o[10]!, o[11]!];
		const shift: Vec = [o[0]! - ref[0], o[1]! - ref[1], o[2]! - ref[2]];
		const place = (v: Vec): Vec => {
			const w = mul3(Ro, v);
			return [w[0] + shift[0], w[1] + shift[1], w[2] + shift[2]];
		};
		for (let ti = triStart; ti < tris.length; ti++) {
			const t = tris[ti]!;
			t.a = place(t.a);
			t.b = place(t.b);
			t.c = place(t.c);
			t.na = mul3(Ro, t.na);
			t.nb = mul3(Ro, t.nb);
			t.nc = mul3(Ro, t.nc);
		}
	}

	const AZ = (CAMERA_AZIMUTH * Math.PI) / 180;
	const EL = (32 * Math.PI) / 180;
	const EYE: Vec = [Math.cos(EL) * Math.sin(AZ), Math.sin(EL), Math.cos(EL) * Math.cos(AZ)];
	const RIGHT: Vec = [Math.cos(AZ), 0, -Math.sin(AZ)];
	const UP = cross(EYE, RIGHT);
	// the sun turns with the camera, so the faces in view stay lit
	const LIGHT = (() => {
		const r = AZ - (35 * Math.PI) / 180,
			[x, z] = [0.35, 0.55];
		return norm([x * Math.cos(r) + z * Math.sin(r), 1, -x * Math.sin(r) + z * Math.cos(r)]);
	})();

	const SS = 2;
	const PAD = 24;
	const maxW = MAX_W;
	const maxH = MAX_H;

	let minX = Infinity,
		minY = Infinity,
		maxX = -Infinity,
		maxY = -Infinity;
	const proj = (p: Vec): Vec => [dot(p, RIGHT), -dot(p, UP), dot(p, EYE)];
	const P = tris.map((t) => [proj(t.a), proj(t.b), proj(t.c)] as [Vec, Vec, Vec]);
	for (const tri of P)
		for (const p of tri) {
			minX = Math.min(minX, p[0]);
			maxX = Math.max(maxX, p[0]);
			minY = Math.min(minY, p[1]);
			maxY = Math.max(maxY, p[1]);
		}
	const scale = Math.min((maxW - 2 * PAD) / (maxX - minX), (maxH - 2 * PAD) / (maxY - minY), 40);
	const width = Math.ceil((maxX - minX) * scale) + 2 * PAD;
	const height = Math.ceil((maxY - minY) * scale) + 2 * PAD;
	const W = width * SS,
		H = height * SS;
	const depth = new Float32Array(W * H).fill(-Infinity);
	const partAt = new Int32Array(W * H).fill(-1);
	const albedo = new Float32Array(W * H * 3);
	const ambient = new Float32Array(W * H * 3);
	const direct = new Float32Array(W * H);
	const specular = new Float32Array(W * H);
	const emissive = new Uint8Array(W * H);

	const FACES: Record<string, { n: Vec; up: Vec }> = {
		Right: { n: [1, 0, 0], up: [0, 1, 0] },
		Left: { n: [-1, 0, 0], up: [0, 1, 0] },
		Top: { n: [0, 1, 0], up: [0, 0, -1] },
		Bottom: { n: [0, -1, 0], up: [0, 0, 1] },
		Back: { n: [0, 0, 1], up: [0, 1, 0] },
		Front: { n: [0, 0, -1], up: [0, 1, 0] },
	};
	const axisSize = (size: Vec, d: Vec) =>
		Math.abs(d[0]) * size[0] + Math.abs(d[1]) * size[1] + Math.abs(d[2]) * size[2];

	const SUN: Vec = [0.82, 0.79, 0.72];
	const SKY: Vec = [0.5, 0.56, 0.66];
	const GROUND: Vec = [0.3, 0.28, 0.26];
	const HALF = norm([LIGHT[0] + EYE[0], LIGHT[1] + EYE[1], LIGHT[2] + EYE[2]]);
	// [strength, sharpness] of the highlight
	const shine: Record<string, [number, number]> = {
		Metal: [0.55, 48],
		DiamondPlate: [0.45, 32],
		Glass: [0.5, 80],
		Ice: [0.4, 60],
		SmoothPlastic: [0.2, 40],
		Plastic: [0.1, 20],
		Fabric: [0, 1],
		Neon: [0, 1],
		Concrete: [0.05, 12],
		Grass: [0, 1],
		Ground: [0, 1],
	};

	// shadow map: depth toward the sun, orthographic
	const LR = norm(cross(LIGHT, Math.abs(LIGHT[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]));
	const LU = cross(LR, LIGHT);
	const lightProj = (p: Vec): Vec => [dot(p, LR), dot(p, LU), dot(p, LIGHT)];
	let sMinX = Infinity,
		sMinY = Infinity,
		sMaxX = -Infinity,
		sMaxY = -Infinity;
	const opaque = (t: Tri) => (t.alpha ?? 1) >= 0.98;
	const casters = tris.filter((t) => !t.decalOnly && opaque(t));
	const LP = casters.map((t) => [lightProj(t.a), lightProj(t.b), lightProj(t.c)] as [Vec, Vec, Vec]);
	for (const tri of LP)
		for (const p of tri) {
			sMinX = Math.min(sMinX, p[0]);
			sMaxX = Math.max(sMaxX, p[0]);
			sMinY = Math.min(sMinY, p[1]);
			sMaxY = Math.max(sMaxY, p[1]);
		}
	const SMR = 3072;
	const texel = Math.max(sMaxX - sMinX, sMaxY - sMinY) / (SMR - 4) || 1;
	const SMW = Math.ceil((sMaxX - sMinX) / texel) + 4,
		SMH = Math.ceil((sMaxY - sMinY) / texel) + 4;
	const shadowDepth = new Float32Array(SMW * SMH).fill(-Infinity);
	hot(() => {
		for (const [a0, b0, c0] of LP) {
			const [a, b, c] = [a0, b0, c0].map(
				(p) => [(p[0] - sMinX) / texel + 2, (p[1] - sMinY) / texel + 2, p[2]] as Vec,
			) as [Vec, Vec, Vec];
			const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
			if (Math.abs(area) < 1e-12) continue;
			const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))),
				x1 = Math.min(SMW - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
			const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))),
				y1 = Math.min(SMH - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
			for (let y = y0; y <= y1; y++)
				for (let x = x0; x <= x1; x++) {
					const px = x + 0.5,
						py = y + 0.5;
					const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
					const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
					const w2 = 1 - w0 - w1;
					if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
					const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
					const at = y * SMW + x;
					if (z > shadowDepth[at]!) shadowDepth[at] = z;
				}
		}
	});
	// 3×3 samples; n pushes the lookup off the surface so it does not shadow itself
	function sunlit(px: number, py: number, pz: number, nx: number, ny: number, nz: number): number {
		const ox = px + nx * texel * 1.5,
			oy = py + ny * texel * 1.5,
			oz = pz + nz * texel * 1.5;
		const q0 = ox * LR[0] + oy * LR[1] + oz * LR[2],
			q1 = ox * LU[0] + oy * LU[1] + oz * LU[2],
			q2 = ox * LIGHT[0] + oy * LIGHT[1] + oz * LIGHT[2];
		const sx = (q0 - sMinX) / texel + 2,
			sy = (q1 - sMinY) / texel + 2;
		let lit = 0;
		for (let dy = -1; dy <= 1; dy++)
			for (let dx = -1; dx <= 1; dx++) {
				const x = Math.floor(sx) + dx,
					y = Math.floor(sy) + dy;
				if (x < 0 || y < 0 || x >= SMW || y >= SMH) {
					lit++;
					continue;
				}
				if (shadowDepth[y * SMW + x]! <= q2 + texel * 1.5) lit++;
			}
		return lit / 9;
	}

	const order = tris
		.map((_, i) => i)
		.filter((i) => opaque(tris[i]!))
		.sort((a, b) => Number(tris[a]!.decalOnly) - Number(tris[b]!.decalOnly));

	// one triangle's shading inputs, built only for triangles that end up visible somewhere
	type Setup = {
		tri: Tri;
		a: Vec;
		b: Vec;
		c: Vec;
		area: number;
		na: Vec;
		nb: Vec;
		nc: Vec;
		neon: boolean;
		ks: number;
		sharp: number;
		decal?: DecalUse & { right: Vec; up: Vec; w: number; h: number };
		mat: ReturnType<typeof materialOf>;
		ua: number;
		va: number;
		base: number[];
	};
	const project = (i: number): { a: Vec; b: Vec; c: Vec; area: number } => {
		const [a, b, c] = P[i]!.map(
			(p) => [((p[0] - minX) * scale + PAD) * SS, ((p[1] - minY) * scale + PAD) * SS, p[2]] as Vec,
		) as [Vec, Vec, Vec];
		return { a, b, c, area: (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) };
	};
	const setups: (Setup | undefined)[] = [];
	const setupOf = (i: number): Setup => {
		const ready = setups[i];
		if (ready) return ready;
		const tri = tris[i] as Tri;
		const info = partInfo[tri.part]!;
		const n = norm(cross(sub(tri.b, tri.a), sub(tri.c, tri.a)));
		let nl = norm(cross(sub(tri.lb, tri.la), sub(tri.lc, tri.la)));
		// a corner normal is on the side its face points; seen from behind, both flip
		const flip = dot(n, EYE) < 0 ? -1 : 1;
		if (flip < 0) nl = [-nl[0], -nl[1], -nl[2]];
		const sideOf = (v: Vec): Vec =>
			dot(v, n) < 0 ? [-v[0] * flip, -v[1] * flip, -v[2] * flip] : [v[0] * flip, v[1] * flip, v[2] * flip];
		const neon = info.material === "Neon";
		const [ks, sharp] = shine[info.material] ?? [0.1, 20];

		// the decal on the box face this surface faces, as Roblox projects it
		let decal: Setup["decal"];
		let bestFace = "",
			best = 0.3;
		for (const [name, f] of Object.entries(FACES)) {
			const d = dot(nl, f.n);
			if (d > best) {
				best = d;
				bestFace = name;
			}
		}
		const d = info.decals.find((d) => d.face === bestFace);
		if (d) {
			const f = FACES[bestFace]!;
			const right = cross(f.up, f.n);
			decal = { ...d, right, up: f.up, w: axisSize(info.size, right), h: axisSize(info.size, f.up) };
		}
		const ax =
			Math.abs(nl[0]) > Math.abs(nl[1])
				? Math.abs(nl[0]) > Math.abs(nl[2])
					? 0
					: 2
				: Math.abs(nl[1]) > Math.abs(nl[2])
					? 1
					: 2;
		const [ua, va] = ax === 0 ? [2, 1] : ax === 1 ? [0, 2] : [0, 1];
		const setup: Setup = {
			tri,
			...project(i),
			na: sideOf(tri.na),
			nb: sideOf(tri.nb),
			nc: sideOf(tri.nc),
			neon,
			ks,
			sharp,
			decal,
			mat: materialOf(info.material),
			ua,
			va,
			base: [(tri.color >> 16) & 255, (tri.color >> 8) & 255, tri.color & 255].map((c) =>
				neon ? Math.min(255, c * 1.25 + 30) : c,
			),
		};
		setups[i] = setup;
		return setup;
	};

	// visibility first, so each pixel is shaded once, by the triangle that ends up in front
	const triAt = new Int32Array(W * H).fill(-1);
	hot(() => {
		for (const i of order) {
			const tri = tris[i]!;
			if (tri.decalOnly) continue;
			const { a, b, c, area } = project(i);
			if (Math.abs(area) < 1e-9) continue;
			const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
			const x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
			const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
			const y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
			for (let y = y0; y <= y1; y++) {
				const py = y + 0.5;
				for (let x = x0; x <= x1; x++) {
					const px = x + 0.5;
					const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
					const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
					const w2 = 1 - w0 - w1;
					if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
					const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
					const at = y * W + x;
					if (z <= depth[at]! + 1e-3) continue;
					depth[at] = z;
					partAt[at] = tri.part;
					triAt[at] = i;
				}
			}
		}
	});

	hot(() => {
		for (let at = 0; at < W * H; at++) {
			const i = triAt[at]!;
			if (i < 0) continue;
			const { tri, a, b, c, area, na, nb, nc, neon, ks, sharp, decal, mat, ua, va, base } = setupOf(i);
			const px = (at % W) + 0.5;
			const py = Math.floor(at / W) + 0.5;
			const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
			const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
			const w2 = 1 - w0 - w1;
			const lx = w0 * tri.la[0] + w1 * tri.lb[0] + w2 * tri.lc[0],
				ly = w0 * tri.la[1] + w1 * tri.lb[1] + w2 * tri.lc[1],
				lz = w0 * tri.la[2] + w1 * tri.lb[2] + w2 * tri.lc[2];
			let r = base[0]!,
				g = base[1]!,
				bl = base[2]!;
			let bump = 1;
			if (mat) {
				const lu = ua === 0 ? lx : ua === 1 ? ly : lz;
				const lv = va === 0 ? lx : va === 1 ? ly : lz;
				const t = texelOf(mat.tex, lu / STUDS_PER_TILE, lv / STUDS_PER_TILE);
				bump = (mat.tex.rgba[t]! + mat.tex.rgba[t + 1]! + mat.tex.rgba[t + 2]!) / 3 / mat.mean;
				r *= bump;
				g *= bump;
				bl *= bump;
			}
			if (decal) {
				// a Texture tiles from the face's top-left corner; a Decal stretches over the face
				const su = lx * decal.right[0] + ly * decal.right[1] + lz * decal.right[2] + decal.w / 2,
					sv = decal.h / 2 - (lx * decal.up[0] + ly * decal.up[1] + lz * decal.up[2]);
				const u = decal.tile
					? (su - decal.offset[0]) / decal.tile[0]
					: Math.min(Math.max(su / decal.w, 0), 0.9999);
				const v = decal.tile
					? (sv - decal.offset[1]) / decal.tile[1]
					: Math.min(Math.max(sv / decal.h, 0), 0.9999);
				const t = texelOf(decal.tex, u, v);
				const rgba = decal.tex.rgba;
				const k = (rgba[t + 3]! / 255) * decal.alpha;
				r = r * (1 - k) + rgba[t]! * decal.tint[0] * k;
				g = g * (1 - k) + rgba[t + 1]! * decal.tint[1] * k;
				bl = bl * (1 - k) + rgba[t + 2]! * decal.tint[2] * k;
			}
			albedo[at * 3] = r;
			albedo[at * 3 + 1] = g;
			albedo[at * 3 + 2] = bl;
			emissive[at] = neon ? 1 : 0;
			if (neon) continue;

			const sx = w0 * na[0] + w1 * nb[0] + w2 * nc[0],
				sy = w0 * na[1] + w1 * nb[1] + w2 * nc[1],
				sz = w0 * na[2] + w1 * nb[2] + w2 * nc[2];
			const len = Math.hypot(sx, sy, sz) || 1;
			const nx = sx / len,
				ny = sy / len,
				nz = sz / len;
			const sky = (ny + 1) / 2;
			for (let k = 0; k < 3; k++) ambient[at * 3 + k] = GROUND[k]! + (SKY[k]! - GROUND[k]!) * sky;
			const facing = nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2];
			const lit =
				facing > 0
					? sunlit(
							w0 * tri.a[0] + w1 * tri.b[0] + w2 * tri.c[0],
							w0 * tri.a[1] + w1 * tri.b[1] + w2 * tri.c[1],
							w0 * tri.a[2] + w1 * tri.b[2] + w2 * tri.c[2],
							nx,
							ny,
							nz,
						)
					: 0;
			direct[at] = Math.max(0, facing) * lit;
			specular[at] =
				facing > 0
					? ks * Math.min(bump, 1.6) * Math.max(0, nx * HALF[0] + ny * HALF[1] + nz * HALF[2]) ** sharp * lit
					: 0;
		}
	});

	// decal-only surfaces blend over the finished albedo of whatever is in front
	hot(() => {
		for (const i of order) {
			if (!tris[i]!.decalOnly) continue;
			const { a, b, c, area, decal } = setupOf(i);
			if (!decal || Math.abs(area) < 1e-9) continue;
			const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
			const x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
			const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
			const y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
			const tri = tris[i]!;
			for (let y = y0; y <= y1; y++) {
				const py = y + 0.5;
				for (let x = x0; x <= x1; x++) {
					const px = x + 0.5;
					const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
					const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
					const w2 = 1 - w0 - w1;
					if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
					const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
					const at = y * W + x;
					if (partAt[at]! < 0 || z < depth[at]! - 0.05) continue;
					const lp: Vec = [
						w0 * tri.la[0] + w1 * tri.lb[0] + w2 * tri.lc[0],
						w0 * tri.la[1] + w1 * tri.lb[1] + w2 * tri.lc[1],
						w0 * tri.la[2] + w1 * tri.lb[2] + w2 * tri.lc[2],
					];
					const su = dot(lp, decal.right) + decal.w / 2,
						sv = decal.h / 2 - dot(lp, decal.up);
					const [u, v] = decal.tile
						? [(su - decal.offset[0]) / decal.tile[0], (sv - decal.offset[1]) / decal.tile[1]]
						: [Math.min(Math.max(su / decal.w, 0), 0.9999), Math.min(Math.max(sv / decal.h, 0), 0.9999)];
					const [dr, dg, db, da] = sample(decal.tex, u, v);
					const k = (da / 255) * decal.alpha;
					if (k < 0.01) continue;
					albedo[at * 3] = albedo[at * 3]! * (1 - k) + dr * decal.tint[0] * k;
					albedo[at * 3 + 1] = albedo[at * 3 + 1]! * (1 - k) + dg * decal.tint[1] * k;
					albedo[at * 3 + 2] = albedo[at * 3 + 2]! * (1 - k) + db * decal.tint[2] * k;
				}
			}
		}
	});

	// AO compares opposite depth samples in pairs: a corner rises toward the eye on both sides, a tilted surface does not
	const pxPerStud = scale * SS;
	const aoRadius = Math.min(24, Math.max(3, 0.7 * pxPerStud));
	const occlusion = new Float32Array(W * H).fill(1);
	const dirs: [number, number][] = [
		[1, 0],
		[0, 1],
		[Math.SQRT1_2, Math.SQRT1_2],
		[Math.SQRT1_2, -Math.SQRT1_2],
	];
	hot(() => {
		for (let y = 0; y < H; y++)
			for (let x = 0; x < W; x++) {
				const at = y * W + x;
				if (partAt[at]! < 0 || emissive[at]) continue;
				const z = depth[at]!;
				let occ = 0,
					n = 0;
				for (const r of [aoRadius * 0.5, aoRadius])
					for (const [dx, dy] of dirs) {
						const ox = Math.round(dx * r),
							oy = Math.round(dy * r);
						const xa = x + ox,
							ya = y + oy,
							xb = x - ox,
							yb = y - oy;
						if (xa < 0 || ya < 0 || xa >= W || ya >= H || xb < 0 || yb < 0 || xb >= W || yb >= H) continue;
						const za = depth[ya * W + xa]!,
							zb = depth[yb * W + xb]!;
						n++;
						if (!Number.isFinite(za) || !Number.isFinite(zb)) continue;
						const studs = r / pxPerStud;
						const rise = (za - z + (zb - z)) / 2;
						if (rise > studs * 3) continue;
						occ += Math.min(1, Math.max(0, rise / studs));
					}
				if (n) occlusion[at] = 1 - 0.6 * (occ / n);
			}
	});

	const final = new Float32Array(W * H * 3);
	hot(() => {
		for (let sy = 0; sy < H; sy++)
			for (let sx = 0; sx < W; sx++) {
				const at = sy * W + sx;
				for (let c = 0; c < 3; c++) {
					if (partAt[at]! < 0) {
						final[at * 3 + c] =
							[150, 196, 232][c]! + ([228, 239, 248][c]! - [150, 196, 232][c]!) * (sy / H);
						continue;
					}
					const alb = albedo[at * 3 + c]!;
					if (emissive[at]) {
						final[at * 3 + c] = alb;
						continue;
					}
					const light = ambient[at * 3 + c]! * occlusion[at]! + SUN[c]! * direct[at]!;
					final[at * 3 + c] = Math.min(255, alb * light + 255 * specular[at]!);
				}
			}
	});

	// translucent surfaces, far to near, blended over what is already drawn
	const glass = tris
		.map((_, i) => i)
		.filter((i) => !opaque(tris[i]!) && (tris[i]!.alpha ?? 1) > 0.01 && !tris[i]!.decalOnly);
	const nearness = (i: number) => P[i]![0][2] + P[i]![1][2] + P[i]![2][2];
	glass.sort((a, b) => nearness(a) - nearness(b));
	hot(() => {
		for (const i of glass) {
			const tri = tris[i]!;
			const info = partInfo[tri.part]!;
			const a0 = tri.alpha!;
			let n = norm(cross(sub(tri.b, tri.a), sub(tri.c, tri.a)));
			if (dot(n, EYE) < 0) n = [-n[0], -n[1], -n[2]];
			const [ks, sharp] = shine[info.material] ?? [0.1, 20];
			const facing = Math.max(0, dot(n, LIGHT));
			const sky = (n[1] + 1) / 2;
			const base = [(tri.color >> 16) & 255, (tri.color >> 8) & 255, tri.color & 255];
			const col = [0, 1, 2].map((k) =>
				Math.min(
					255,
					base[k]! * (GROUND[k]! + (SKY[k]! - GROUND[k]!) * sky + SUN[k]! * facing) +
						255 * ks * Math.max(0, dot(n, HALF)) ** sharp,
				),
			);
			const q = P[i]!.map(
				(p) => [((p[0] - minX) * scale + PAD) * SS, ((p[1] - minY) * scale + PAD) * SS, p[2]] as Vec,
			);
			const [a, b, c] = q as [Vec, Vec, Vec];
			const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
			if (Math.abs(area) < 1e-9) continue;
			const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))),
				x1 = Math.min(W - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
			const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))),
				y1 = Math.min(H - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
			for (let y = y0; y <= y1; y++)
				for (let x = x0; x <= x1; x++) {
					const px = x + 0.5,
						py = y + 0.5;
					const w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
					const w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
					const w2 = 1 - w0 - w1;
					if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
					const z = w0 * a[2] + w1 * b[2] + w2 * c[2];
					const at = y * W + x;
					if (z <= depth[at]! + 1e-3) continue;
					for (let k = 0; k < 3; k++) final[at * 3 + k] = final[at * 3 + k]! * (1 - a0) + col[k]! * a0;
				}
		}
	});

	const out = new Uint8Array(width * height * 4);
	hot(() => {
		for (let y = 0; y < height; y++)
			for (let x = 0; x < width; x++) {
				const sum = [0, 0, 0];
				for (let dy = 0; dy < SS; dy++)
					for (let dx = 0; dx < SS; dx++) {
						const at = (y * SS + dy) * W + x * SS + dx;
						for (let c = 0; c < 3; c++) sum[c]! += final[at * 3 + c]!;
					}
				const o = (y * width + x) * 4;
				out[o] = sum[0]! / (SS * SS);
				out[o + 1] = sum[1]! / (SS * SS);
				out[o + 2] = sum[2]! / (SS * SS);
				out[o + 3] = 255;
			}
	});

	return {
		png: Image.encodePng(out, width, height),
		stats: { blocks: stats.blocks, unknown: [...stats.missing], offPlot: stats.offPlot },
	};
}
