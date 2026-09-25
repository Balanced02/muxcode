# Night shift, real time

The asset pipeline behind the Agents tab's Night shift view: the office from the `night-shift` still
(`designs/agents-view/night-shift`), rebuilt as real-time assets that three.js loads in the app. The still is an offline
EEVEE render with ray tracing, volumetrics and depth of field. None of that runs live, so the pipeline moves the
expensive parts into files ahead of time: lighting into lightmaps, depth of field into the city plate, and the haze
into additive cards.

Output goes to `apps/desktop/src/renderer/src/components/session/agents/office/assets/`, about 2.2 MB in all:

| File | What it is |
|---|---|
| `office-room.glb` | The shell: floor, walls, ceiling, both runs of window frame, pendants, credenza, plants, the city-plate cards and the haze cards |
| `office-room-lightmap.png` | The night baked into the shell by Cycles: moonlight through the mullions, the window fill, the city's glow |
| `office-desk.glb` | One desk station: desk, monitor with its own `Screen` mesh, keyboard, mouse, mug, chair with a reclining back, floor shadow cards, anchor nodes |
| `office-desk-lightmap.png` | The room's light on the station, baked with the station standing in the baked room |
| `office-desk-glow.png` | The station lit by its own screen alone. The app tints it per agent, so each monitor colours its own desk |
| `office-desk-shadow.png` | Soft contact shadows for the floor under the desk (left half) and under the chair (right half) |
| `office-agent.glb` | The mannequin: one skinned body, the collar ring as its own mesh on the neck bone, clips `typing`, `reading`, `done`, `standing` |
| `office-city.png` | The skyline as a bokeh plate: a procedural city shot through a real thin lens in Cycles |
| `manifest.json` | The binding contract: which texture goes on which material and UV set, at what intensity, plus anchors, chair placement per pose, and the grade |

Nothing is baked at a fixed agent count. The app instances one desk per agent (1 to 8) and puts an agent on each desk's
`AgentSeat` node.

## Regenerate

From the repo root:

```sh
node designs/agents-view/night-shift-realtime/build.mjs              # city -> room -> desk -> agent, then the manifest
node designs/agents-view/night-shift-realtime/build.mjs desk agent   # only some stages, then the manifest
NSRT_FAST=1 node designs/agents-view/night-shift-realtime/build.mjs  # an eighth of the samples, for a quick look only
```

A fast build marks itself: the manifest gains `fastStages`, and the asset test fails until those stages are rebuilt at
full samples. To keep a fast build away from the committed files altogether, point `NSRT_ASSETS` and `NSRT_WORK` at a
temp directory.

Each stage is one headless Blender run, equivalent to:

```sh
"/Applications/Blender.app/Contents/MacOS/Blender" --background --factory-startup --python designs/agents-view/night-shift-realtime/room.py
```

The stages depend on each other in order. `room` lights the room with the city plate, and `desk` bakes the one desk
station inside the baked room, so its light is the shell's light. It is baked at a single spot, mid-floor and square to
the window, and every instance carries that spot's light wherever the app places or turns it. In a room this dim and
evenly lit the difference does not read; each desk's own light comes from its glow bake and live screen light. A full
build takes five to eight minutes on an M-series GPU. Cycles uses Metal when it is there and the CPU otherwise. The
build fails if the asset folder grows past 3 MB.

Intermediates (`.blend` snapshots for inspection, the raw EXR of the plate, `build-info.json` with the bake peaks)
go to `designs/exports/agents-view/night-shift-realtime/`, which is gitignored. A `.blend` stores absolute paths, so
none is ever committed. Every path in the scripts resolves from the scripts' own location.

## Rules the assets keep

- **No texture inside a GLB.** Under the renderer CSP (`connect-src 'self'`), three's GLTFLoader loads an embedded image
  through a `fetch()` of a `blob:` URL. The CSP blocks that fetch, and the texture is dropped with nothing but a
  `console.error`. So every image is a separate PNG, loaded with `TextureLoader` (an `<img>`, allowed by
  `img-src 'self'`), and bound by material name as `manifest.json` says. The GLBs hold geometry and PBR factors only.
- **No Draco, KTX2 or meshopt.** Each needs a decoder bundled in the app, and the files are small without them.
- **glTF UVs.** Every texture binds with `flipY = false`. That includes the live `CanvasTexture` on `Screen`, whose
  TEXCOORD_0 spans 0..1 with (0,0) at the top-left corner as seen from the chair.
- **Lightmaps on TEXCOORD_1** (`texture.channel = 1`). TEXCOORD_0 on lightmapped meshes is a box projection in metres,
  left free for detail textures.
- **Lightmap scale.** Each lightmap PNG stores light / peak, sRGB-encoded so the darks keep their codes. three's
  `lightMap` is irradiance, and Cycles' diffuse light is irradiance / pi, so `lightMapIntensity` = pi * peak * gain.
  The gain (2.5) is a grade: the still's haze lifted every surface. The manifest carries the result.
- **Names are the contract.** Nodes, materials, bones and clips are named for what the app does with them. No custom
  properties are exported (`export_extras` off), and `npm run check:privacy` reads each GLB's JSON chunk. It skips
  PNGs as binary, so `write_png` writes no text chunks (no `tEXt`, `iTXt`, `zTXt` or `eXIf`), and the asset test
  holds it to that.

## How it was checked

The assets were loaded in a throwaway three.js page outside the repo, under the renderer's exact
Content-Security-Policy, over `file://`, in headless Chrome (WebGL2 on the GPU). Stock Chrome refuses a `fetch()` from
one `file://` URL to another, so the page ran with `--allow-file-access-from-files`; the app's `loadFile` page needs no
such flag (a probe in the repo's Electron fetched a `.glb` over `file://`, unpacked and from inside `app.asar`). That
flag only lifts Chrome's file-origin rule, not the CSP, which still applied in full. The page assembled six desks in the
still's two angled pods, put a `CanvasTexture` on every `Screen`, posed five agents and rendered with the manifest's
grade. It recorded no CSP violations and no console errors, and every PNG loaded. The renders were compared by eye with
`overview.png` and `closeup.png` of the still. The same assets also rendered one desk alone and eight desks on two
benches of four. On an M4 Max the six-desk overview cost about 3 ms a frame at 1600x1000 with bloom (125 draw calls,
37k triangles).

`apps/desktop/tests/unit/renderer/session/office/officeAssets.test.ts` pins what would otherwise break silently: no
image inside a GLB, no decoder extension, no `extras`, no text chunk in a PNG, the size budget, every node, material,
texture and UV set the manifest names existing in its GLB, the Screen's 0..1 UVs, the four clips, and the collar on
the neck bone.

What does not carry over from the still: true volumetric light (cards stand in for it), depth of field inside the room
(only the plate has it), ray-traced reflections (the floor's glossy smears come from the screens' RectAreaLights
instead), and soft shadows from the live lights.
