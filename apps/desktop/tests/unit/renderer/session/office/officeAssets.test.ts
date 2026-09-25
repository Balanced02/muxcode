// The Night shift office assets (components/session/agents/office/assets, built by
// designs/agents-view/night-shift-realtime/build.mjs) and the names the app binds them by. What is pinned here is what
// breaks silently otherwise: an image inside a GLB is dropped under the renderer CSP (connect-src 'self' blocks the
// blob: fetch three's GLTFLoader makes for it, with only a console.error), a Draco/KTX2/meshopt extension needs a
// decoder the app does not bundle, and a renamed node or material leaves a lightmap, a tint or a live screen unbound.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = path.resolve(__dirname, '../../../../../src/renderer/src/components/session/agents/office/assets');
const BUDGET = 3 * 1024 * 1024;

interface Gltf {
  asset: { version: string };
  nodes: { name?: string; mesh?: number; children?: number[]; extras?: unknown }[];
  meshes: { name?: string; primitives: { attributes: Record<string, number>; material?: number }[] }[];
  materials?: { name?: string; doubleSided?: boolean }[];
  accessors: { bufferView?: number; byteOffset?: number; count: number; type: string; componentType: number }[];
  bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  buffers: { uri?: string }[];
  animations?: { name?: string }[];
  skins?: { joints: number[] }[];
  images?: unknown[];
  textures?: unknown[];
  extensionsUsed?: string[];
}

function readGlb(file: string): { json: Gltf; bin: Buffer } {
  const buf = readFileSync(path.join(DIR, file));
  expect(buf.readUInt32LE(0), `${file} magic`).toBe(0x46546c67); // "glTF"
  expect(buf.readUInt32LE(4), `${file} version`).toBe(2);
  const jsonLength = buf.readUInt32LE(12);
  expect(buf.readUInt32LE(16), `${file} first chunk`).toBe(0x4e4f534a); // "JSON"
  const json = JSON.parse(buf.toString('utf8', 20, 20 + jsonLength)) as Gltf;
  const binAt = 20 + jsonLength;
  expect(buf.readUInt32LE(binAt + 4), `${file} second chunk`).toBe(0x004e4942); // "BIN\0"
  return { json, bin: buf.subarray(binAt + 8, binAt + 8 + buf.readUInt32LE(binAt)) };
}

const manifest = JSON.parse(readFileSync(path.join(DIR, 'manifest.json'), 'utf8'));
const room = readGlb(manifest.room.file);
const desk = readGlb(manifest.desk.file);
const agent = readGlb(manifest.agent.file);
const nodeNames = (g: Gltf) => g.nodes.map((n) => n.name);
const materialName = (g: Gltf, index: number | undefined) => (index === undefined ? undefined : g.materials?.[index]?.name);
const primitivesOf = (g: Gltf, material: string) =>
  g.meshes.flatMap((m) => m.primitives).filter((p) => materialName(g, p.material) === material);

function floats(g: { json: Gltf; bin: Buffer }, accessor: number): number[] {
  const a = g.json.accessors[accessor]!;
  expect(a.componentType, 'float accessor').toBe(5126);
  const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type]!;
  const view = g.json.bufferViews[a.bufferView!]!;
  const stride = view.byteStride ?? width * 4;
  const out: number[] = [];
  for (let i = 0; i < a.count; i++) {
    for (let k = 0; k < width; k++) out.push(g.bin.readFloatLE((view.byteOffset ?? 0) + (a.byteOffset ?? 0) + i * stride + k * 4));
  }
  return out;
}

function pngSize(file: string): [number, number] {
  const buf = readFileSync(path.join(DIR, file));
  expect(buf.subarray(0, 8).toString('hex'), `${file} PNG signature`).toBe('89504e470d0a1a0a');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

/** The chunk types of a PNG, in order ([u32 length][4-byte type][data][u32 crc] after the 8-byte signature). */
function pngChunks(file: string): string[] {
  const buf = readFileSync(path.join(DIR, file));
  const types: string[] = [];
  for (let at = 8; at + 8 <= buf.length; at += 12 + buf.readUInt32BE(at)) types.push(buf.toString('latin1', at + 4, at + 8));
  return types;
}

/** Every object key anywhere in a parsed glTF document. */
function allKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) allKeys(v, out);
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      allKeys(v, out);
    }
  }
  return out;
}

describe('office assets', () => {
  it('come from a full build, not an NSRT_FAST one', () => {
    // build.mjs lists every stage whose last run was fast (an eighth of the samples: grainy lightmaps, a noisy plate)
    expect(manifest.fastStages).toBeUndefined();
  });

  it('ship exactly the files the manifest names, inside the size budget', () => {
    const named = new Set<string>(['manifest.json', manifest.room.file, manifest.desk.file, manifest.agent.file]);
    for (const t of Object.values(manifest.textures) as { file: string }[]) named.add(t.file);
    const present = readdirSync(DIR);
    expect(new Set(present)).toEqual(named);
    const total = present.reduce((sum, f) => sum + statSync(path.join(DIR, f)).size, 0);
    expect(total).toBeLessThan(BUDGET);
  });

  it('keep every texture out of the GLBs and use no extension that needs a decoder', () => {
    for (const { json } of [room, desk, agent]) {
      expect(json.images ?? []).toEqual([]);
      expect(json.textures ?? []).toEqual([]);
      expect(json.buffers.every((b) => b.uri === undefined)).toBe(true); // the one buffer is the GLB's own BIN chunk
      for (const ext of json.extensionsUsed ?? []) {
        expect(['KHR_draco_mesh_compression', 'KHR_texture_basisu', 'EXT_meshopt_compression', 'EXT_texture_webp']).not.toContain(ext);
      }
      // Not on nodes, materials, meshes or the scene: an add-on's custom property is free text a path can ride in.
      expect(allKeys(json).has('extras')).toBe(false);
    }
  });

  it('carry no text metadata in the PNGs, which the privacy check skips as binary', () => {
    // check-privacy reads a GLB's JSON chunk but passes over a PNG, so a tEXt/iTXt/zTXt/eXIf chunk (an encoder's
    // "Software", a source path, a camera's EXIF) would ship unscanned. nsrt.write_png writes none; this keeps it so.
    for (const { file } of Object.values(manifest.textures) as { file: string }[]) {
      const types = pngChunks(file);
      expect(types[0], file).toBe('IHDR');
      expect(types.at(-1), file).toBe('IEND');
      for (const t of types) expect(['tEXt', 'zTXt', 'iTXt', 'eXIf'], `${file} ${t}`).not.toContain(t);
    }
  });

  it('bind every node, material, texture and UV set the manifest names to something that exists', () => {
    const materials = (g: Gltf) => (g.materials ?? []).map((m) => m.name);
    const bindings: [Gltf, { texture?: string; materials?: string[] }][] = [
      [room.json, manifest.room.lightMap], [room.json, manifest.room.cityPlate], [room.json, manifest.room.haze],
      [desk.json, manifest.desk.lightMap], [desk.json, manifest.desk.glow], [desk.json, manifest.desk.shadow],
      [desk.json, { materials: [manifest.desk.screen.material] }], [agent.json, { materials: [manifest.agent.collar.material] }],
    ];
    for (const [g, spec] of bindings) {
      for (const name of spec.materials ?? []) {
        expect(materials(g), name).toContain(name);
        if (spec.texture === undefined) continue;
        // the texture's `uv` is the three.js channel, so the primitive needs that TEXCOORD set
        const uv = manifest.textures[spec.texture]?.uv;
        expect(uv, `${spec.texture} is a manifest texture`).toBeTypeOf('number');
        for (const p of primitivesOf(g, name)) expect(Object.keys(p.attributes), `${name} uv ${uv}`).toContain(`TEXCOORD_${uv}`);
      }
    }
    const roomNodes = [...manifest.room.cityPlate.nodes, manifest.room.haze.node];
    const deskNodes = [...manifest.desk.shadow.nodes, manifest.desk.screen.node, manifest.desk.glowLight.anchor,
      ...Object.keys(manifest.desk.anchors), manifest.agent.attachTo];
    for (const n of roomNodes) expect(nodeNames(room.json), n).toContain(n);
    for (const n of deskNodes) expect(nodeNames(desk.json), n).toContain(n);
    expect(nodeNames(agent.json)).toContain(manifest.agent.collar.node);
    // a chair placement for every clip, plus the empty desk
    expect(Object.keys(manifest.agent.chair).sort()).toEqual([...manifest.agent.clips, 'empty'].sort());
  });

  it('give every lightmapped material a second UV set, and nothing else', () => {
    for (const [g, spec] of [[room, manifest.room], [desk, manifest.desk]] as const) {
      for (const name of spec.lightMap.materials as string[]) {
        const prims = primitivesOf(g.json, name);
        expect(prims.length, `${name} is used`).toBeGreaterThan(0);
        for (const p of prims) expect(Object.keys(p.attributes), name).toContain('TEXCOORD_1');
      }
      expect(spec.lightMap.intensity).toBeGreaterThan(0);
    }
    expect(manifest.desk.glow.intensity).toBeGreaterThan(0);
    for (const p of primitivesOf(room.json, 'Haze')) {
      expect(Object.keys(p.attributes)).toContain('COLOR_0');
      expect(Object.keys(p.attributes)).not.toContain('COLOR_1'); // one falloff, not two copies of it
    }
  });

  it('are single-sided, apart from the haze cards the app draws double-sided anyway', () => {
    for (const { json } of [room, desk, agent]) {
      for (const m of json.materials ?? []) if (m.name !== 'Haze') expect(m.doubleSided ?? false, m.name).toBe(false);
    }
  });

  it('name the desk station parts the app places, tints and animates', () => {
    for (const n of ['DeskStation', 'Desk', 'Monitor', 'Screen', 'Keyboard', 'Chair', 'ChairBack', 'ContactShadow', 'ChairShadow',
      'AgentSeat', 'TagAnchor', 'GlowAnchor']) {
      expect(nodeNames(desk.json)).toContain(n);
    }
    for (const n of ['Floor', 'Walls', 'Ceiling', 'WindowFrames', 'Pendants', 'CityPlate', 'CityPlateLeft', 'Haze']) {
      expect(nodeNames(room.json)).toContain(n);
    }
  });

  it('give the Screen its own material and a 0..1 UV set for a live CanvasTexture', () => {
    const [screen] = primitivesOf(desk.json, 'Screen');
    expect(screen).toBeDefined();
    expect(Object.keys(screen!.attributes)).not.toContain('TEXCOORD_1');
    const uv = floats(desk, screen!.attributes.TEXCOORD_0!);
    const us = uv.filter((_, i) => i % 2 === 0);
    const vs = uv.filter((_, i) => i % 2 === 1);
    expect([Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)].map((x) => Math.round(x * 1e4) / 1e4)).toEqual([0, 1, 0, 1]);
  });

  it('rig the agent with the manifest clips and the collar on the neck bone', () => {
    const names = nodeNames(agent.json);
    expect(names).toEqual(expect.arrayContaining(['Agent', 'Body', 'Collar', 'neck']));
    expect(agent.json.skins?.length).toBe(1);
    expect((agent.json.animations ?? []).map((a) => a.name).sort()).toEqual([...manifest.agent.clips].sort());
    const neck = agent.json.nodes.find((n) => n.name === 'neck')!;
    const descendants = (n: Gltf['nodes'][number]): string[] =>
      (n.children ?? []).flatMap((i) => [agent.json.nodes[i]!.name ?? '', ...descendants(agent.json.nodes[i]!)]);
    expect(descendants(neck)).toContain('Collar');
    expect(primitivesOf(agent.json, 'Collar').length).toBe(1);
  });

  it('size the textures as the bakes and the screen contract assume', () => {
    expect(pngSize(manifest.textures.roomLightmap.file)).toEqual([1024, 1024]);
    expect(pngSize(manifest.textures.deskLightmap.file)).toEqual([512, 512]);
    expect(pngSize(manifest.textures.deskGlow.file)).toEqual([512, 512]);
    expect(pngSize(manifest.textures.shadow.file)).toEqual([512, 256]);
    expect(pngSize(manifest.textures.city.file)).toEqual([2048, 768]);
    expect(manifest.desk.screen.canvas[0] / manifest.desk.screen.canvas[1]).toBeCloseTo(
      manifest.desk.screen.size[0] / manifest.desk.screen.size[1], 5);
  });
});
