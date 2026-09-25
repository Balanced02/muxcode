// @vitest-environment jsdom
// The Night shift desks and mannequins, built from the REAL office-desk.glb and office-agent.glb (DESIGN §6.1 "Agents view styles";
// manifest.json: "the lightmapped desk materials and the Collar are shared in the template: clone them per copy before tinting").
// Pinned here because both failures are silent on screen until two agents sit side by side, or until agents have come and gone
// for an hour:
// - every desk owns its materials, so one agent's colour never tints another's desk, collar or glow, and the template stays clean;
// - removing a desk frees everything it made — materials, the screen's CanvasTexture, the spawn beam, and the bone texture the
//   renderer gives each cloned skeleton — and nothing of the shared template, which lives for the run.
// Clips follow the motion budget: a held clip, and every clip under reduced motion, sits paused at frame 0.
// No WebGL: three's scene graph runs in jsdom, and the canvas 2D context is a stub.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OfficeAssets, OfficeManifest } from '../../../../../src/renderer/src/components/session/agents/office/scene/loadOfficeAssets';
import { buildDesk } from '../../../../../src/renderer/src/components/session/agents/office/scene/DeskStation';
import { createMannequin } from '../../../../../src/renderer/src/components/session/agents/office/scene/Mannequin';
import { OfficeRuntime } from '../../../../../src/renderer/src/components/session/agents/office/scene/officeRuntime';

const DIR = path.resolve(__dirname, '../../../../../src/renderer/src/components/session/agents/office/assets');
const manifest = JSON.parse(readFileSync(path.join(DIR, 'manifest.json'), 'utf8')) as OfficeManifest;

async function glb(file: string): Promise<GLTF> {
  const buf = readFileSync(path.join(DIR, file));
  // A fresh ArrayBuffer of this realm: GLTFLoader tells binary from JSON with `instanceof ArrayBuffer`.
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return new GLTFLoader().parseAsync(ab, '');
}

/** Just enough of a 2D context for the spawn beam's ramp (the screen painter is not run here). */
const fake2d = {
  fillStyle: '',
  createLinearGradient: () => ({ addColorStop: () => undefined }),
  fillRect: () => undefined,
} as unknown as CanvasRenderingContext2D;

let assets: OfficeAssets;

beforeAll(async () => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => fake2d) as never);
  const [desk, agent] = await Promise.all([glb(manifest.desk.file), glb(manifest.agent.file)]);
  const tex = () => new THREE.Texture();
  assets = {
    manifest, room: undefined as unknown as GLTF, desk, agent,
    textures: { roomLightmap: tex(), deskLightmap: tex(), deskGlow: tex(), shadow: tex(), city: tex() },
  };
});
afterAll(() => {
  vi.restoreAllMocks();
});

function materialsOf(root: THREE.Object3D): Set<THREE.Material> {
  const out = new Set<THREE.Material>();
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    for (const x of Array.isArray(m) ? m : [m]) out.add(x);
  });
  return out;
}

function geometriesOf(root: THREE.Object3D): Set<THREE.BufferGeometry> {
  const out = new Set<THREE.BufferGeometry>();
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.add((o as THREE.Mesh).geometry);
  });
  return out;
}

const templateMaterials = () => new Set([...materialsOf(assets.desk.scene), ...materialsOf(assets.agent.scene)]);
const collarOf = (root: THREE.Object3D) => [...materialsOf(root)].find((m) => m.name === manifest.agent.collar.material) as THREE.MeshStandardMaterial;

/** Records which of `things` fire their `dispose` event. */
function watchDispose(things: Iterable<THREE.EventDispatcher<{ dispose: object }>>): Set<unknown> {
  const fired = new Set<unknown>();
  for (const t of things) t.addEventListener('dispose', () => fired.add(t));
  return fired;
}

describe('Office desks and mannequins', () => {
  it('give every desk its own materials, so one agent\'s colour never reaches another desk or the template', () => {
    const runtime = new OfficeRuntime();
    const a = buildDesk(assets, 'wf#0', runtime, '#6A9BCC');
    const b = buildDesk(assets, 'wf#1', runtime, '#E07A9E');
    // The body's translucent copy is swapped in only while the agent is queued: count it too.
    a.mannequin.setGhost(true);
    const matsA = new Set([...materialsOf(a.root)]);
    a.mannequin.setGhost(false);
    for (const m of materialsOf(a.root)) matsA.add(m);
    const matsB = materialsOf(b.root);
    const template = templateMaterials();

    expect(matsA.size).toBeGreaterThan(8);
    expect([...matsA].filter((m) => matsB.has(m))).toEqual([]);
    expect([...matsA].filter((m) => template.has(m))).toEqual([]);
    // Every lightmapped material the manifest names is a per-desk copy carrying the glow bake.
    expect(a.glowMats.map((m) => m.name).sort()).toEqual([...manifest.desk.glow.materials].sort());
    expect(a.glowMats.every((m) => m.emissiveMap === assets.textures.deskGlow)).toBe(true);

    const templateCollar = collarOf(assets.agent.scene).color.getHex();
    a.mannequin.setColor(new THREE.Color('#E3B341'));
    for (const m of a.glowMats) m.emissive.set('#E3B341');
    expect(collarOf(a.root).color.getHex()).toBe(new THREE.Color('#E3B341').getHex());
    expect(collarOf(b.root).color.getHex()).toBe(new THREE.Color('#E07A9E').getHex());
    expect(collarOf(assets.agent.scene).color.getHex()).toBe(templateCollar);
    expect(b.glowMats.every((m) => m.emissive.getHex() !== new THREE.Color('#E3B341').getHex())).toBe(true);
    a.dispose();
    b.dispose();
  });

  it('frees everything a removed desk made, including its skeleton\'s bone texture, and nothing of the template', () => {
    const runtime = new OfficeRuntime();
    const desk = buildDesk(assets, 'agent-tide', runtime, '#7FB069');
    expect(runtime.desks.has('agent-tide')).toBe(true);
    // What the renderer does on a skinned mesh's first draw.
    const skeletons: THREE.Skeleton[] = [];
    desk.root.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) skeletons.push((o as THREE.SkinnedMesh).skeleton);
    });
    expect(skeletons.length).toBeGreaterThan(0);
    for (const s of skeletons) s.computeBoneTexture();
    const boneTextures = skeletons.map((s) => s.boneTexture!);

    desk.mannequin.setGhost(true);
    const mats = materialsOf(desk.root);
    desk.mannequin.setGhost(false);
    for (const m of materialsOf(desk.root)) mats.add(m);
    const beamGeometries = geometriesOf(desk.beam.group);
    const beamTextures = [...materialsOf(desk.beam.group)].map((m) => (m as THREE.MeshBasicMaterial).alphaMap).filter((t): t is THREE.Texture => !!t);
    const owned = [...mats, desk.screenTex, ...boneTextures, ...beamGeometries, ...beamTextures];
    const shared = [
      ...templateMaterials(), ...geometriesOf(assets.desk.scene), ...geometriesOf(assets.agent.scene), ...Object.values(assets.textures),
    ];
    const freed = watchDispose(owned);
    const touched = watchDispose(shared);

    desk.dispose();

    expect(owned.filter((x) => !freed.has(x)).map((x) => `${x.constructor.name} ${(x as { name?: string }).name ?? ''}`.trim())).toEqual([]);
    expect(touched.size).toBe(0);
    expect(skeletons.every((s) => s.boneTexture === null)).toBe(true);
    expect(runtime.desks.has('agent-tide')).toBe(false);
  });

  it('holds a clip at frame 0 when the pose says so, and every clip under reduced motion', () => {
    const m = createMannequin(assets, new THREE.Color('#C58AF9'));
    const action = (name: string) => m.mixer.existingAction(THREE.AnimationClip.findByName(assets.agent.animations, name)!)!;

    m.play('typing', { held: false, animate: true, phase: 1.3 });
    expect(action('typing').paused).toBe(false);

    m.play('done', { held: true, animate: false, phase: 1.3 });
    expect(action('done').paused).toBe(true);
    expect(action('done').time).toBe(0);

    // Reduced motion ("still"): a pose that would loop is held too, and nothing cross-fades.
    m.play('typing', { held: false, animate: false, phase: 1.3 });
    expect(action('typing').paused).toBe(true);
    expect(action('typing').time).toBe(0);
    expect(action('done').isRunning()).toBe(false);
    m.dispose();
  });
});
