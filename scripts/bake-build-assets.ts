// Bakes assets/builds, what /builds renders from, out of an export of the game:
//   bun run scripts/bake-build-assets.ts <export dir> <game repo>
// The export dir holds what the game's tooling writes (see GAME_INTEGRATION.md, "Build pictures"):
//   models.json   every block model's parts, exported from a running Studio (BlocksModels exist only at runtime)
//   unions.json   every union in game/Assets by "name|size", flattened from its source parts by Lune
//   plot.json     the map parts under one plot, relative to its BuildingArea
//   meshes/<id>.mesh, textures/<id>.png   the assets they name, downloaded through Open Cloud
// Meshes are decoded here so the bot needs no Draco decoder, and textures are shrunk: at about a pixel per stud a
// render never samples more than 256 of a texture's pixels across.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error draco3d ships no types
import draco3d from "draco3d";
import { Image } from "../src/helpers/Image.ts";

type Mesh = { pos: Float32Array; idx: Uint32Array };

const [exportDir, gameRepo] = process.argv.slice(2);
if (!exportDir || !gameRepo) throw new Error("usage: bake-build-assets.ts <export dir> <game repo>");
const out = `${import.meta.dir}/../assets/builds`;
mkdirSync(`${out}/textures`, { recursive: true });

const decoderModule: any = await draco3d.createDecoderModule({});

function parseMesh(buf: Buffer): Mesh {
	const nl = buf.indexOf(10);
	const version = buf.subarray(0, nl).toString("latin1").trim();
	const at = nl + 1;
	if (version === "version 2.00") return parseV2(buf, at);
	if (version.startsWith("version 3.") || version.startsWith("version 4.") || version.startsWith("version 5."))
		return parseV4(buf, at, version);
	if (version.startsWith("version 6.") || version.startsWith("version 7.")) return parseChunked(buf, at);
	throw new Error(`unsupported ${version}`);
}

function parseV2(b: Buffer, at: number): Mesh {
	const headerSize = b.readUInt16LE(at);
	const vertexSize = b.readUInt8(at + 2);
	const numVerts = b.readUInt32LE(at + 4);
	const numFaces = b.readUInt32LE(at + 8);
	let o = at + headerSize;
	const pos = new Float32Array(numVerts * 3);
	for (let i = 0; i < numVerts; i++, o += vertexSize) {
		pos[i * 3] = b.readFloatLE(o);
		pos[i * 3 + 1] = b.readFloatLE(o + 4);
		pos[i * 3 + 2] = b.readFloatLE(o + 8);
	}
	const idx = new Uint32Array(numFaces * 3);
	for (let i = 0; i < numFaces * 3; i++, o += 4) idx[i] = b.readUInt32LE(o);
	return { pos, idx };
}

function parseV4(b: Buffer, at: number, version: string): Mesh {
	const headerSize = b.readUInt16LE(at);
	let numVerts: number, numFaces: number, numLods: number, numBones = 0;
	if (version.startsWith("version 3.")) {
		// u16 header, u8 vertexSize, u8 faceSize, u16 lodOffsetSize, u16 numLods, u32 verts, u32 faces
		numLods = b.readUInt16LE(at + 6);
		numVerts = b.readUInt32LE(at + 8);
		numFaces = b.readUInt32LE(at + 12);
	} else {
		numVerts = b.readUInt32LE(at + 4);
		numFaces = b.readUInt32LE(at + 8);
		numLods = b.readUInt16LE(at + 12);
		numBones = b.readUInt16LE(at + 14);
	}
	let o = at + headerSize;
	const vsize = 40;
	const pos = new Float32Array(numVerts * 3);
	for (let i = 0; i < numVerts; i++, o += vsize) {
		pos[i * 3] = b.readFloatLE(o);
		pos[i * 3 + 1] = b.readFloatLE(o + 4);
		pos[i * 3 + 2] = b.readFloatLE(o + 8);
	}
	if (numBones > 0) o += numVerts * 8;
	const faceStart = o;
	o += numFaces * 12;
	let first = 0;
	let last = numFaces;
	if (numLods >= 2) {
		first = b.readUInt32LE(o);
		last = b.readUInt32LE(o + 4);
	}
	const idx = new Uint32Array((last - first) * 3);
	for (let i = 0; i < idx.length; i++) idx[i] = b.readUInt32LE(faceStart + first * 12 + i * 4);
	return { pos, idx };
}

function parseChunked(b: Buffer, at: number): Mesh {
	let mesh: Mesh | undefined;
	let lods: number[] | undefined;
	let o = at;
	while (o + 16 <= b.length) {
		const type = b.subarray(o, o + 8).toString("latin1");
		const ver = b.readUInt32LE(o + 8);
		const size = b.readUInt32LE(o + 12);
		const data = b.subarray(o + 16, o + 16 + size);
		if (type === "COREMESH") mesh = ver === 2 ? decodeDraco(data.subarray(4, 4 + data.readUInt32LE(0))) : coreV1(data);
		if (type.startsWith("LODS")) {
			const count = data.readUInt32LE(3);
			lods = [];
			for (let i = 0; i < count; i++) lods.push(data.readUInt32LE(7 + i * 4));
		}
		o += 16 + size;
	}
	if (!mesh) throw new Error("no COREMESH");
	if (lods && lods.length >= 2 && (lods[1] as number) > (lods[0] as number))
		mesh = { pos: mesh.pos, idx: mesh.idx.slice((lods[0] as number) * 3, (lods[1] as number) * 3) };
	return mesh;
}

function coreV1(d: Buffer): Mesh {
	const numVerts = d.readUInt32LE(0);
	const pos = new Float32Array(numVerts * 3);
	let o = 4;
	for (let i = 0; i < numVerts; i++, o += 40) {
		pos[i * 3] = d.readFloatLE(o);
		pos[i * 3 + 1] = d.readFloatLE(o + 4);
		pos[i * 3 + 2] = d.readFloatLE(o + 8);
	}
	const numFaces = d.readUInt32LE(o);
	o += 4;
	const idx = new Uint32Array(numFaces * 3);
	for (let i = 0; i < idx.length; i++, o += 4) idx[i] = d.readUInt32LE(o);
	return { pos, idx };
}

function decodeDraco(bytes: Buffer): Mesh {
	const m = decoderModule;
	const decoder = new m.Decoder();
	const buffer = new m.DecoderBuffer();
	buffer.Init(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length), bytes.length);
	const dmesh = new m.Mesh();
	const status = decoder.DecodeBufferToMesh(buffer, dmesh);
	if (!status.ok()) throw new Error(`draco: ${status.error_msg()}`);
	const attr = decoder.GetAttribute(dmesh, decoder.GetAttributeId(dmesh, m.POSITION));
	const numPoints = dmesh.num_points();
	const arr = new m.DracoFloat32Array();
	decoder.GetAttributeFloatForAllPoints(dmesh, attr, arr);
	const pos = new Float32Array(numPoints * 3);
	for (let i = 0; i < pos.length; i++) pos[i] = arr.GetValue(i);
	const numFaces = dmesh.num_faces();
	const idx = new Uint32Array(numFaces * 3);
	const ia = new m.DracoInt32Array();
	for (let f = 0; f < numFaces; f++) {
		decoder.GetFaceFromMesh(dmesh, f, ia);
		idx[f * 3] = ia.GetValue(0);
		idx[f * 3 + 1] = ia.GetValue(1);
		idx[f * 3 + 2] = ia.GetValue(2);
	}
	for (const x of [arr, ia, dmesh, buffer, decoder]) m.destroy(x);
	return { pos, idx };
}

// ---------- meshes ----------

const chunks: Buffer[] = [];
const index: Record<string, number> = {};
let offset = 0;
for (const file of readdirSync(`${exportDir}/meshes`)) {
	const id = file.match(/^(\d+)\.mesh$/)?.[1];
	if (!id) continue;
	let mesh: Mesh;
	try {
		mesh = parseMesh(readFileSync(`${exportDir}/meshes/${file}`));
	} catch (err) {
		console.warn(`mesh ${id} skipped: ${(err as Error).message}`);
		continue;
	}
	const bytes = Buffer.alloc(8 + mesh.pos.length * 4 + mesh.idx.length * 4);
	bytes.writeUInt32LE(mesh.pos.length / 3, 0);
	bytes.writeUInt32LE(mesh.idx.length, 4);
	mesh.pos.forEach((v, i) => bytes.writeFloatLE(v, 8 + i * 4));
	mesh.idx.forEach((v, i) => bytes.writeUInt32LE(v, 8 + mesh.pos.length * 4 + i * 4));
	index[id] = offset;
	offset += bytes.length;
	chunks.push(bytes);
}
writeFileSync(`${out}/meshes.bin`, Buffer.concat(chunks));
writeFileSync(`${out}/meshes.json`, JSON.stringify(index));
console.log(`meshes: ${Object.keys(index).length}, ${(offset / 1e6).toFixed(1)} MB`);

// ---------- textures ----------

const SIDE = 256;
let textures = 0;
for (const file of readdirSync(`${exportDir}/textures`)) {
	if (!/^\d+\.png$/.test(file)) continue;
	const tex = Image.decodePng(readFileSync(`${exportDir}/textures/${file}`));
	const scale = Math.min(1, SIDE / Math.max(tex.w, tex.h));
	const w = Math.max(1, Math.round(tex.w * scale));
	const h = Math.max(1, Math.round(tex.h * scale));
	const rgba = new Uint8Array(w * h * 4);
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++) {
			const x0 = Math.floor((x * tex.w) / w), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * tex.w) / w));
			const y0 = Math.floor((y * tex.h) / h), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * tex.h) / h));
			const sum = [0, 0, 0, 0];
			for (let sy = y0; sy < y1; sy++)
				for (let sx = x0; sx < x1; sx++) for (let c = 0; c < 4; c++) sum[c]! += tex.rgba[(sy * tex.w + sx) * 4 + c]!;
			const n = (x1 - x0) * (y1 - y0);
			for (let c = 0; c < 4; c++) rgba[(y * w + x) * 4 + c] = Math.round(sum[c]! / n);
		}
	writeFileSync(`${out}/textures/${file}`, Image.encodePng(rgba, w, h));
	textures++;
}
console.log(`textures: ${textures}`);

// ---------- block models, unions, the plot ----------

const models = JSON.parse(readFileSync(`${exportDir}/models.json`, "utf8"));
writeFileSync(`${out}/models.json`, JSON.stringify(models.blocks ?? models));

// Lune writes an empty list as {}
const unions: Record<string, { pos: unknown; neg: unknown }> = JSON.parse(readFileSync(`${exportDir}/unions.json`, "utf8"));
for (const u of Object.values(unions)) {
	u.pos = Object.values(u.pos as object);
	u.neg = Object.values(u.neg as object);
}
writeFileSync(`${out}/unions.json`, JSON.stringify(unions));
writeFileSync(`${out}/plot.json`, readFileSync(`${exportDir}/plot.json`));

// ---------- materials ----------

// the engine's Enum.Material values, which saves carry; read with Lune's Enum.Material:GetEnumItems()
const ids: Record<number, string> = {
	256: "Plastic", 272: "SmoothPlastic", 288: "Neon", 512: "Wood", 528: "WoodPlanks", 784: "Marble", 788: "Basalt",
	800: "Slate", 804: "CrackedLava", 816: "Concrete", 820: "Limestone", 832: "Granite", 836: "Pavement", 848: "Brick",
	864: "Pebble", 880: "Cobblestone", 896: "Rock", 912: "Sandstone", 1040: "CorrodedMetal", 1056: "DiamondPlate",
	1072: "Foil", 1088: "Metal", 1280: "Grass", 1284: "LeafyGrass", 1296: "Sand", 1312: "Fabric", 1328: "Snow",
	1344: "Mud", 1360: "Ground", 1376: "Asphalt", 1392: "Salt", 1536: "Ice", 1552: "Glacier", 1568: "Glass",
	1584: "ForceField", 2304: "Cardboard", 2305: "Carpet", 2306: "CeramicTiles", 2307: "ClayRoofTiles",
	2308: "RoofShingles", 2309: "Leather", 2310: "Plaster", 2311: "Rubber",
};
// each material's picker texture, as Materials.ts lists it: `Name: { id: "…" }` or `Name: GenericWithID("…")`
const materialsTs = readFileSync(`${gameRepo}/src/engine/shared/data/Materials.ts`, "utf8");
const materialTextures: Record<string, string> = {};
for (const [, name, id] of materialsTs.matchAll(/(\w+): (?:\{\s*id: |GenericWithID\(|Objects\.deepCombine\(GenericWithID\()"(\d+)"/g))
	if (existsSync(`${out}/textures/${id}.png`)) materialTextures[name!] = id!;
writeFileSync(`${out}/materials.json`, JSON.stringify({ ids, textures: materialTextures }));
console.log(`materials: ${Object.keys(materialTextures).length} textured`);
