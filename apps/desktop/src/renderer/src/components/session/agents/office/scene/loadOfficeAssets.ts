// Loads the Night shift office's assets once per app run (DESIGN §6.1 "Agents view styles"; the contract is office/assets/manifest.json
// and designs/agents-view/night-shift-realtime/README.md). Lazy chunk only.
//
// Rules the assets keep, and why this loader looks the way it does:
// - No texture lives inside a GLB: under the renderer CSP (connect-src 'self') GLTFLoader's fetch of an embedded image's blob: URL
//   is blocked and the texture silently dropped. Every image is its own PNG, loaded with TextureLoader (an <img>, allowed by
//   img-src 'self') and bound by material name as the manifest says.
// - Each GLB and PNG is imported `?url&no-inline`, so Vite emits it as a file and never inlines it as a data: URL into a chunk
//   (tests/unit/rendererChunks.test.ts checks the build output).
// - No Draco, KTX2 or meshopt: GLTFLoader runs without decoders.
// - glTF UV convention: every texture binds with flipY = false; `channel` is the manifest's uv set; `colorSpace` srgb or none.
//
// The result is a module-level promise, so switching views or sessions never reloads it. The templates are never disposed (they
// live for the run); every mount clones what it changes and disposes its clones (DeskStation, Room). A failed load clears the
// promise, so "Try again" loads afresh.

import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import manifestJson from '../assets/manifest.json';
import agentUrl from '../assets/office-agent.glb?url&no-inline';
import cityUrl from '../assets/office-city.png?url&no-inline';
import deskGlowUrl from '../assets/office-desk-glow.png?url&no-inline';
import deskLightmapUrl from '../assets/office-desk-lightmap.png?url&no-inline';
import deskShadowUrl from '../assets/office-desk-shadow.png?url&no-inline';
import deskUrl from '../assets/office-desk.glb?url&no-inline';
import roomLightmapUrl from '../assets/office-room-lightmap.png?url&no-inline';
import roomUrl from '../assets/office-room.glb?url&no-inline';

export type OfficeManifest = typeof manifestJson;
export const manifest: OfficeManifest = manifestJson;

export type TextureKey = keyof OfficeManifest['textures'];

const TEXTURE_URLS: Record<TextureKey, string> = {
  roomLightmap: roomLightmapUrl,
  deskLightmap: deskLightmapUrl,
  deskGlow: deskGlowUrl,
  shadow: deskShadowUrl,
  city: cityUrl,
};

export interface OfficeAssets {
  manifest: OfficeManifest;
  room: GLTF;
  desk: GLTF;
  agent: GLTF;
  textures: Record<TextureKey, THREE.Texture>;
}

/** 3 models + 5 textures. */
export const OFFICE_ASSET_COUNT = 3 + Object.keys(TEXTURE_URLS).length;

let pending: Promise<OfficeAssets> | undefined;
let loaded = 0;
const listeners = new Set<(done: number, total: number) => void>();

function tick(): void {
  loaded++;
  for (const l of listeners) l(loaded, OFFICE_ASSET_COUNT);
}

/** The screens paint in Geist; wait for the faces so the first paint is not in a fallback font (they are bundled: no network). */
async function loadFonts(): Promise<void> {
  if (typeof document === 'undefined' || !document.fonts?.load) return;
  await Promise.all([
    document.fonts.load("20px 'Geist Mono Variable'"),
    document.fonts.load("600 24px 'Geist Variable'"),
  ]).catch(() => undefined);
}

async function load(): Promise<OfficeAssets> {
  loaded = 0;
  const gltf = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();
  const model = async (url: string) => {
    const g = await gltf.loadAsync(url);
    tick();
    return g;
  };
  const texture = async (key: TextureKey) => {
    const spec = manifest.textures[key];
    const t = await texLoader.loadAsync(TEXTURE_URLS[key]);
    t.flipY = false;
    t.channel = spec.uv;
    t.colorSpace = spec.colorSpace === 'srgb' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 8;
    t.needsUpdate = true;
    tick();
    return [key, t] as const;
  };
  const [room, desk, agent, textures] = await Promise.all([
    model(roomUrl),
    model(deskUrl),
    model(agentUrl),
    Promise.all((Object.keys(TEXTURE_URLS) as TextureKey[]).map(texture)).then((list) => Object.fromEntries(list) as Record<TextureKey, THREE.Texture>),
    loadFonts(),
  ]);
  return { manifest, room, desk, agent, textures };
}

/**
 * Lets go of the GPU copies of the shared templates when a scene's renderer goes away. A WebGLRenderer hooks a `dispose` listener
 * onto every texture and geometry it uploads, and never unhooks it itself (WebGLRenderer.dispose leaves them), so templates that
 * live for the whole run would keep every unmounted Office's renderer — its caches, programs and context — reachable: about 1.4 MB
 * per visit. Dispatching `dispose` frees those copies in each renderer that made one and removes the listeners; the image and
 * attribute data stay, so the next mount simply uploads them again.
 */
export function releaseGpuCopies(assets: OfficeAssets): void {
  const geometries = new Set<THREE.BufferGeometry>();
  for (const g of [assets.room, assets.desk, assets.agent]) {
    g.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) geometries.add(o.geometry as THREE.BufferGeometry);
    });
  }
  for (const geo of geometries) geo.dispose();
  for (const t of Object.values(assets.textures)) t.dispose();
  // RectAreaLightUniformsLib.init() keeps its lookup tables on UniformsLib for the run: the same hook, the same release.
  const lib = THREE.UniformsLib as unknown as Record<string, unknown>;
  for (const k of ['LTC_FLOAT_1', 'LTC_FLOAT_2', 'LTC_HALF_1', 'LTC_HALF_2']) {
    const t = lib[k];
    if (t instanceof THREE.Texture) t.dispose();
  }
}

/** The assets, loaded once per run. `onProgress` hears "3 of 8" as files land (and the current count at once). */
export function loadOfficeAssets(onProgress?: (done: number, total: number) => void): { promise: Promise<OfficeAssets>; stop(): void } {
  if (onProgress) {
    listeners.add(onProgress);
    onProgress(loaded, OFFICE_ASSET_COUNT);
  }
  if (!pending) {
    pending = load().catch((e: unknown) => {
      pending = undefined;
      throw e instanceof Error ? e : new Error('The office could not load.');
    });
  }
  return {
    promise: pending,
    stop: () => {
      if (onProgress) listeners.delete(onProgress);
    },
  };
}
