// Night shift, real time: rebuild the office assets the app loads.
//   node designs/agents-view/night-shift-realtime/build.mjs            every stage, in order
//   node designs/agents-view/night-shift-realtime/build.mjs desk agent only those stages (then the manifest)
// Stages: city (the bokeh plate) -> room (shell + lightmap) -> desk (station + lightmaps) -> agent (rig + clips),
// then manifest (assets/manifest.json, the binding contract). room needs city's plate; desk needs room's bake scene.
// NSRT_FAST=1 bakes with an eighth of the samples, for a quick look; never commit a fast build (the manifest then
// lists the stages in `fastStages`, and the asset test fails until they are rebuilt without it).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
// NSRT_ASSETS / NSRT_WORK redirect both, as in nsrt.py: a smoke build into a temp dir leaves the committed assets alone.
const assets = process.env.NSRT_ASSETS || path.join(repo, 'apps/desktop/src/renderer/src/components/session/agents/office/assets');
const work = process.env.NSRT_WORK || path.join(repo, 'designs/exports/agents-view/night-shift-realtime');
const BLENDER = process.env.BLENDER || '/Applications/Blender.app/Contents/MacOS/Blender';
const STAGES = ['city', 'room', 'desk', 'agent'];
const BUDGET = 3 * 1024 * 1024; // the whole folder: it ships inside the app

const asked = process.argv.slice(2);
for (const s of asked) {
  if (!STAGES.includes(s) && s !== 'manifest') {
    console.error(`unknown stage ${s}; stages: ${STAGES.join(' ')} manifest`);
    process.exit(2);
  }
}
const run = asked.length ? STAGES.filter((s) => asked.includes(s)) : STAGES;

for (const stage of run) {
  const t0 = Date.now();
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', path.join(here, `${stage}.py`)], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const out = `${r.stdout}\n${r.stderr}`;
  const lines = out.split('\n').filter((l) => /NSRT:|Error|Traceback/.test(l));
  console.log(`${stage}: exit ${r.status} in ${((Date.now() - t0) / 1000).toFixed(0)} s\n  ${lines.join('\n  ')}`);
  if (r.status !== 0 || /Traceback/.test(out)) {
    console.error(out.split('\n').slice(-40).join('\n'));
    process.exit(1);
  }
}

// ---------------------------------------------------------------------------------------------- manifest
// Everything the app needs to put the office together that it cannot read from the GLBs. Coordinates are three.js
// space (metres, Y up). The bake peaks come from the last build of each stage (build-info.json); everything else is
// the grade chosen by rendering the assembled office in three.js next to the reference still.
const infoPath = path.join(work, 'build-info.json');
const info = fs.existsSync(infoPath) ? JSON.parse(fs.readFileSync(infoPath, 'utf8')) : {};
const manifestPath = path.join(assets, 'manifest.json');
const previous = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
const round = (x) => Number(x.toPrecision(5));
function peak(key, previousValue) {
  const v = info[key] ?? previousValue;
  if (!(v > 0)) {
    console.error(`no ${key}: run the stage that bakes it first`);
    process.exit(1);
  }
  return v;
}
// Each lightmap PNG holds (Cycles diffuse light / peak), sRGB-encoded. three.js wants irradiance, and Cycles' diffuse
// light for a white surface is irradiance / PI, so intensity = PI * peak * GAIN. GAIN is the grade: the reference
// still's volumetric haze lifted every surface, and the baked night alone reads too dark next to it.
const GAIN = 2.5;
const LIGHTMAPPED_DESK = ['DeskTop', 'DeskMetal', 'Felt', 'MonitorBody', 'Keyboard', 'ChairFabric', 'ChairFrame', 'Mug'];
const roomPeak = peak('roomLightmapPeak', previous?.room.lightMap.peak);
const deskPeak = peak('deskLightmapPeak', previous?.desk.lightMap.peak);
const glowPeak = peak('deskGlowPeak', previous?.desk.glow.intensity);
// Every stage whose last run was an NSRT_FAST one (nsrt.record). Its noisy output is fine to look at and wrong to
// ship, so the manifest says so and officeAssets.test.ts fails while it does.
const fastStages = STAGES.filter((s) => info[`${s}Fast`] === true);

const manifest = {
  about: 'Night shift office assets. Built by designs/agents-view/night-shift-realtime/build.mjs; do not edit by hand.',
  ...(fastStages.length ? { fastStages } : {}),
  space: 'three.js: metres, +Y up. Every texture binds with flipY false (glTF UV convention); uv is the texture channel.',
  textures: {
    roomLightmap: { file: 'office-room-lightmap.png', colorSpace: 'srgb', uv: 1 },
    deskLightmap: { file: 'office-desk-lightmap.png', colorSpace: 'srgb', uv: 1 },
    deskGlow: { file: 'office-desk-glow.png', colorSpace: 'srgb', uv: 1 },
    shadow: { file: 'office-desk-shadow.png', colorSpace: 'none', uv: 0 },
    city: { file: 'office-city.png', colorSpace: 'srgb', uv: 0 },
  },
  room: {
    file: 'office-room.glb',
    lightMap: {
      texture: 'roomLightmap',
      intensity: round(Math.PI * roomPeak * GAIN),
      peak: round(roomPeak),
      materials: ['Floor', 'Wall', 'Ceiling', 'Frame', 'CeilingLight', 'Credenza'],
    },
    // Unlit and unfogged: the plate carries its own defocus and grade. Its horizon row sits at the overview camera's
    // eye height, 30 m beyond the glass; CityPlateLeft is the same plate mirrored, beyond the left run of glass.
    cityPlate: { nodes: ['CityPlate', 'CityPlateLeft'], materials: ['CityPlate'], texture: 'city', unlit: true, fog: false },
    // Unlit, additive, depthWrite off, fog off, double-sided; colour = look.haze.color * look.haze.amount times the
    // mesh's vertex colour (COLOR_0, the falloff).
    haze: { node: 'Haze', materials: ['Haze'], vertexColors: true },
  },
  desk: {
    file: 'office-desk.glb',
    pitch: 1.42, // centre to centre along a bench; the desk is 1.40 wide
    lightMap: { texture: 'deskLightmap', intensity: round(Math.PI * deskPeak * GAIN), peak: round(deskPeak), materials: LIGHTMAPPED_DESK },
    // The station lit by its own screen at radiance 1, albedo included: bind as emissiveMap, set emissive to
    // glow colour * strength and emissiveIntensity to `intensity`. Emissive black when the screen is off.
    glow: {
      texture: 'deskGlow',
      intensity: round(glowPeak),
      materials: LIGHTMAPPED_DESK,
      color: 'the agent colour mixed 35% toward white (as in the reference still)',
      strength: 60,
    },
    // Live light for what the bake cannot know about (the agent in the chair, the floor, the neighbours): a
    // RectAreaLight the size of the screen on GlowAnchor, whose -Z faces the chair. Same colour as the glow.
    glowLight: { anchor: 'GlowAnchor', width: 0.72, height: 0.45, intensity: 12 },
    screen: {
      node: 'Screen',
      material: 'Screen',
      size: [0.72, 0.45],
      canvas: [1024, 640],
      uv: 'UV (0,0) is the top-left corner seen from the chair: a CanvasTexture needs flipY = false',
      // an unlit material showing the canvas at this multiple, so the screen face blooms a little
      intensity: 1.4,
    },
    // Unlit black, the shadow texture as alphaMap (green channel), transparent, depthWrite off, drawn before the desk.
    shadow: { nodes: ['ContactShadow', 'ChairShadow'], materials: ['ContactShadow'], texture: 'shadow', opacity: 0.8 },
    anchors: {
      AgentSeat: 'office-agent.glb goes here: the floor under the seated pelvis; the agent faces -Z, the monitor',
      TagAnchor: 'the top edge of the monitor, for the HUD tag',
      GlowAnchor: 'the screen centre, -Z toward the chair, for the RectAreaLight',
    },
  },
  agent: {
    file: 'office-agent.glb',
    attachTo: 'AgentSeat',
    clone: 'SkeletonUtils.clone (the body is skinned)',
    clips: ['typing', 'reading', 'done', 'standing'],
    collar: { node: 'Collar', material: 'Collar', emissiveIntensity: 5 },
    // Where each pose wants the desk's Chair, relative to where the GLB puts it, and ChairBack's rotation.x (degrees).
    chair: {
      typing: { offset: [0, 0, 0], recline: 0 },
      reading: { offset: [0, 0, -0.04], recline: 0 },
      done: { offset: [0, 0, 0.02], recline: 14 },
      standing: { offset: [0.1, 0, -0.4], recline: 0 },
      empty: { offset: [0, 0, -0.2], recline: 0 },
    },
  },
  look: {
    toneMapping: 'Neutral',
    exposure: 1.1,
    background: '#05070c',
    fog: { type: 'exp2', color: '#121b30', density: 0.045 },
    haze: { color: '#5f7cc4', amount: 0.12 },
    bloom: { strength: 0.55, radius: 0.5, threshold: 0.6 },
    // a dim environment for glossy reflections (a dark box with a cool window band), at this intensity
    environmentIntensity: 0.3,
    lights: {
      hemisphere: { sky: '#26304a', ground: '#07080c', intensity: 0.6 },
      moon: { color: '#8ca8ff', intensity: 0.25, from: [2.8, 4.5, -7.8] },
    },
    // Close to a monitor the haze would sit between the lens and the screen: the still thinned it for its close-up too.
    closeup: { exposure: 0.95, fogDensity: 0.03, hazeAmount: 0.03 },
  },
  cameras: {
    // world space, the still's overview (27 mm on a 36 mm-wide sensor, 16:10)
    overview: { position: [0.15, 1.72, 5.3], target: [0, 0.95, -2.4], fov: 45.2 },
    // desk-station space: over the agent's right shoulder on a long lens (the still's 88 mm), the screen near-frontal
    closeup: { space: 'desk', position: [1.3, 2.0, 2.4], target: [-0.1, 1.1, -0.56], fov: 14.6 },
  },
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

let total = 0;
for (const f of fs.readdirSync(assets).sort()) {
  const n = fs.statSync(path.join(assets, f)).size;
  total += n;
  console.log(`  ${f.padEnd(28)} ${(n / 1024).toFixed(0).padStart(5)} KB`);
}
console.log(`  ${'total'.padEnd(28)} ${(total / 1024).toFixed(0).padStart(5)} KB (budget ${BUDGET / 1024} KB)`);
if (fastStages.length) console.warn(`fast build (${fastStages.join(', ')}): for a look only; rebuild those stages without NSRT_FAST before committing`);
if (total > BUDGET) {
  console.error('over budget');
  process.exit(1);
}
