# Agents view styles

Six drawn directions for the Agents tab (`docs/DESIGN.md` §6.1, "Agents view styles"): six ways to show a session's agents at
work, each as an **overview** and the **close-up** you get by clicking an agent's monitor. They are design samples, not product
code. Every screen uses placeholder data only (project Harbor).

**Chosen:** **Live graph** (`graph-2d`) is the default view and **Night shift** (`night-shift`) the alternate the tab toggles to.
The other four are recorded here, not built, so they can be regenerated and offered later as a style picker in Settings.

| Key | Style | Drawn with | Status |
|---|---|---|---|
| `graph-2d` | Live graph: the workflow as columns of agent cards, each showing its live diff, test run or note, over a timeline | HTML + SVG | **default** |
| `night-shift` | Night shift: a dark office lit by the agents' monitors, mannequins in account colours, a blurred city behind the glass | Blender + HTML | **alternate** |
| `iso-studio` | Isometric studio: round robots at desks on two floor pods, one per workflow phase | Blender + HTML | recorded |
| `diorama` | Floating diorama: toy bots in a cut-away office block floating in the dark, tilt-shift | Blender + HTML | recorded |
| `control-room` | Command deck: a circular mission-control room around a holographic workflow table | Blender + HTML | recorded |
| `pixel-office` | Pixel office: a 2D pixel-art office with chips and emote bubbles | HTML canvas | recorded |

## Regenerate

One command per style, from the repo root (it also works from any other directory):

```sh
node designs/agents-view/graph-2d/render.mjs
node designs/agents-view/night-shift/render.mjs
node designs/agents-view/iso-studio/render.mjs
node designs/agents-view/diorama/render.mjs
node designs/agents-view/control-room/render.mjs
node designs/agents-view/pixel-office/render.mjs
```

The four 3D styles run three steps: headless Chrome draws the monitor textures from `screens.html`, headless Blender builds and
renders `scene.py`, and headless Chrome composes the render with the app's HUD. Each step runs alone as
`node render.mjs <step>`, where the steps are `screens`, `blender` and `compose` (`textures`, `blender` and `compose` for
`night-shift`). The Blender step is equivalent to:

```sh
"/Applications/Blender.app/Contents/MacOS/Blender" --background --factory-startup --python designs/agents-view/night-shift/scene.py -- overview
```

`graph-2d` and `pixel-office` take an optional view (`overview` or `closeup`); `DSF=2` renders `graph-2d` at 2x.

## Output

Renders land in `designs/exports/agents-view/<key>/`, which is gitignored: `overview.png` and `closeup.png`, plus a `build/`
folder with the intermediate textures, raw Blender renders and projected anchor points. Nothing is written into this folder.

## Requirements

- `npm install` at the repo root. The scripts load `playwright-core` from the root `node_modules`, and the HTML pages and
  Blender scenes load Geist and Geist Mono from `node_modules/@expo-google-fonts` at runtime. No font files are kept here.
- Google Chrome. It runs headless with a throwaway `--user-data-dir` in the OS temp folder and never uses your own profile.
- Blender 5.x for the four 3D styles (last run with 5.2.1).
- `CHROME` and `BLENDER` override the default macOS app paths.

Every path resolves from the file's own location (the repo root is three levels up), so nothing depends on where the repo is
checked out.
