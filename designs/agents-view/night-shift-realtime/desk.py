# Night shift, real time: one desk station, baked, that the app instances once per agent (1 to 8 of them).
#   Blender --background --factory-startup --python desk.py
# Needs room.py first: the desk is baked standing inside the baked room (office-room-bake.blend), under the same night,
# so its light is the shell's light. It is baked once, at PLACE (mid-floor, square to the window), and every instance
# carries that one spot's light wherever the app puts it and however it turns it. That holds up because the room is lit
# dimly and broadly; what differs per desk (its own screen, the agent in the chair) comes from the glow bake and the
# live RectAreaLight, not from this lightmap.
# Writes assets/office-desk.glb and three PNGs:
#   office-desk-lightmap.png  the room's light on the station (lightMap, TEXCOORD_1)
#   office-desk-glow.png      the station lit by its own screen alone, albedo included (emissiveMap, TEXCOORD_1): the
#                             app tints it with what the screen shows, so each agent's monitor colours its own desk
#   office-desk-shadow.png    soft contact shadows for the floor: the desk footprint on the left half, the chair's on
#                             the right (ContactShadow and ChairShadow planes; the chair's moves with the chair)
#
# Station space (Blender): origin on the floor at the middle of the desk's front edge, +Y toward the monitor, the seated
# agent at y = -0.5 facing +Y. In three.js that is: desk toward -Z, agent at +Z 0.5 facing -Z.
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

# No __pycache__ next to the sources: a .pyc embeds the absolute path of the file it came from, and a binary
# file is one the privacy check cannot read.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsrt  # noqa: E402
from nsrt import T, Rx, Rz, box, cyl, ball, plane  # noqa: E402

RES = 512
SHADOW = 256  # each half of the shadow texture
DESK_W, DESK_D, TOP_Z = 1.40, 0.82, 0.74  # a 1.42 m pitch between stations leaves a 2 cm seam
MON_Y, MON_Z, SCR_W, SCR_H = 0.56, 1.17, 0.72, 0.45
SEAT = Vector((0, -0.5, 0))
PLACE = T(0, 1.25, 0)  # where the station stands in the room for the bake (mid-floor, facing the window)

bpy.ops.wm.open_mainfile(filepath=os.path.join(nsrt.WORK, "office-room-bake.blend"))
scene = bpy.context.scene
room_objects = list(bpy.data.objects)
room_lights = [o for o in room_objects if o.type == "LIGHT"]
nsrt.MATS.clear()

# ---------------------------------------------------------------------------------------------- materials
M_TOP = nsrt.mat("DeskTop", (0.035, 0.034, 0.036, 1), 0.28, coat=0.4)
M_METAL = nsrt.mat("DeskMetal", (0.02, 0.02, 0.022, 1), 0.35, 0.8)
M_FELT = nsrt.mat("Felt", (0.024, 0.027, 0.032, 1), 0.95)
M_MON = nsrt.mat("MonitorBody", (0.012, 0.012, 0.013, 1), 0.3, 0.5)
# Off by default (a dark matte panel). The app lights it with a CanvasTexture: see manifest.json "desk.screen".
M_SCREEN = nsrt.mat("Screen", (0.004, 0.004, 0.005, 1), 0.3, spec=0.5)  # matte: a glossy face mirrors the neighbours' lights
M_KEY = nsrt.mat("Keyboard", (0.03, 0.03, 0.033, 1), 0.5)
M_CHAIR = nsrt.mat("ChairFabric", (0.02, 0.021, 0.024, 1), 0.85)
M_CHAIRF = nsrt.mat("ChairFrame", (0.03, 0.03, 0.032, 1), 0.3, 0.9)
M_MUG = nsrt.mat("Mug", (0.55, 0.53, 0.5, 1), 0.3)
M_SHADOW = nsrt.mat("ContactShadow", (0, 0, 0, 1), 1.0, spec=0.0)
M_SHADOW.node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 0.99  # exported as alphaMode BLEND
M_SHADOW.surface_render_method = "BLENDED"

S = PLACE
parts = {}


def add(node, o):
    parts.setdefault(node, []).append(o)
    return o


# ---------------------------------------------------------------------------------------------- desk
add("Desk", box("top", (DESK_W, DESK_D, 0.04), S @ T(0, DESK_D / 2, TOP_Z), M_TOP, bevel=0.008))
for sx in (-DESK_W / 2 + 0.05, DESK_W / 2 - 0.05):
    add("Desk", box(f"leg_{sx}", (0.05, 0.72, 0.72), S @ T(sx, 0.41, 0.36), M_METAL))
add("Desk", box("beam", (DESK_W - 0.14, 0.04, 0.08), S @ T(0, 0.70, 0.62), M_METAL))
add("Desk", box("divider", (DESK_W, 0.035, 0.42), S @ T(0, 0.84, TOP_Z + 0.02 + 0.21), M_FELT, bevel=0.01))

# monitor: the bezel, neck and base; the screen is its own mesh so the app can swap its material
add("Monitor", box("bezel", (SCR_W + 0.035, 0.03, SCR_H + 0.035), S @ T(0, MON_Y + 0.016, MON_Z), M_MON, bevel=0.006))
add("Monitor", box("neck", (0.05, 0.03, 0.3), S @ T(0, MON_Y + 0.06, 0.92), M_MON))
add("Monitor", box("base", (0.26, 0.2, 0.014), S @ T(0, MON_Y + 0.02, 0.767), M_MON, bevel=0.004))
# 0.72 x 0.45 m (16:10), facing the agent. UV (0,0) is the bottom-left corner seen from the chair; the glTF exporter
# flips V, so in three.js (0,0) is the TOP-left: a CanvasTexture drawn the normal way up needs flipY = false.
screen = plane("Screen", SCR_W, SCR_H, S @ T(0, MON_Y - 0.0005, MON_Z) @ Rx(math.pi / 2), M_SCREEN)

add("Keyboard", box("keyboard", (0.42, 0.14, 0.016), S @ T(-0.03, 0.18, TOP_Z + 0.028), M_KEY, bevel=0.004))
add("Mouse", box("mouse", (0.06, 0.1, 0.025), S @ T(0.32, 0.18, TOP_Z + 0.032), M_KEY, bevel=0.012))
add("Mug", cyl("mug", 0.042, 0.1, S @ T(0.5, 0.36, TOP_Z + 0.07), M_MUG))

# ---------------------------------------------------------------------------------------------- chair
C = S @ T(*SEAT)  # the chair stands under the seated agent
add("Chair", box("seat", (0.48, 0.46, 0.07), C @ T(0, 0, 0.46), M_CHAIR, bevel=0.03))
add("Chair", cyl("post", 0.025, 0.36, C @ T(0, 0, 0.25), M_CHAIRF, verts=16))
for i in range(5):
    a = 2 * math.pi * i / 5
    add("Chair", box(f"cleg_{i}", (0.035, 0.3, 0.03), C @ Rz(a) @ T(0, 0.15, 0.07), M_CHAIRF))
    add("Chair", ball(f"caster_{i}", C @ Rz(a), Vector((0, 0.29, 0.03)), 0.028, M_CHAIRF, u=10, v=6))
HINGE = C @ T(0, -0.25, 0.5)  # ChairBack pivots here: rotation.x = +angle tilts it back (same sign in three.js)
add("ChairBack", box("backpost", (0.05, 0.03, 0.26), HINGE @ T(0, -0.02, 0.1), M_CHAIRF))
add("ChairBack", box("back", (0.42, 0.05, 0.22), HINGE @ T(0, 0.0, 0.27), M_CHAIR, bevel=0.022))

# contact shadow cards on the floor (baked below)
DESK_CARD = (1.9, Vector((0, 0.43, 0)))
CHAIR_CARD = (1.0, SEAT)
desk_card = plane("ContactShadow", DESK_CARD[0], DESK_CARD[0], S @ T(*DESK_CARD[1]) @ T(0, 0, 0.002), M_SHADOW)
chair_card = plane("ChairShadow", CHAIR_CARD[0], CHAIR_CARD[0], S @ T(*CHAIR_CARD[1]) @ T(0, 0, 0.003), M_SHADOW)

# ---------------------------------------------------------------------------------------------- lightmaps
lit = [o for objs in parts.values() for o in objs]
for o in lit:
    nsrt.realize(o)
nsrt.lightmap_uvs(lit, RES, margin_px=4)
nsrt.use_gpu_cycles(scene, 1024)

# 1. the room's light on the station, screen dark
ambient = nsrt.bake(lit, RES, margin=2)
amb_peak = nsrt.save_lightmap(ambient, ambient[..., 3] > 0.5, os.path.join(nsrt.ASSETS, "office-desk-lightmap.png"))

# 2. the station lit by its own screen alone, white at radiance 1, albedo included (DIFFUSE with COLOR)
for o in room_lights:
    o.hide_render = True
scene.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.0
for m in bpy.data.materials:  # the city plates and the pendant strips go dark too
    for n in m.node_tree.nodes if m.node_tree else []:
        if n.type == "EMISSION":
            n.inputs["Strength"].default_value = 0.0
        elif n.type == "BSDF_PRINCIPLED" and m.name == "CeilingLight":
            n.inputs["Emission Strength"].default_value = 0.0
screen.data.materials[0] = nsrt.emission_only("screen_glow", (1, 1, 1, 1), 1.0)
glow = nsrt.bake(lit, RES, passes=("DIRECT", "INDIRECT", "COLOR"), margin=2)
glow_peak = nsrt.save_lightmap(glow, glow[..., 3] > 0.5, os.path.join(nsrt.ASSETS, "office-desk-glow.png"))
screen.data.materials[0] = M_SCREEN

# 3. contact shadows: ambient occlusion on the two floor cards, each with only its own object casting
for o in room_objects:
    o.hide_render = True
world = scene.world
world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.0
world.light_settings.distance = 0.9
scene.cycles.samples = 64 if nsrt.FAST else 512


def ao_card(card, casters, hidden):
    for o in hidden:
        o.hide_render = True
    for o in casters:
        o.hide_render = False
    arr = nsrt.bake([card], SHADOW, kind="AO", passes=(), uv_layer="UVMap", margin=0)
    for o in hidden:
        o.hide_render = False
    occ = 1.0 - arr[..., 0]
    # fade to nothing at the card's rim, so the card's edge never shows on the floor
    yy, xx = np.mgrid[0:SHADOW, 0:SHADOW] / (SHADOW - 1) * 2 - 1
    rim = np.clip((1 - np.maximum(abs(xx), abs(yy))) / 0.18, 0, 1)
    return np.clip(occ * 1.25, 0, 1) * rim


chair_parts = parts["Chair"] + parts["ChairBack"]
desk_parts = [o for n, objs in parts.items() if n not in ("Chair", "ChairBack") for o in objs]
# (each card hides the other: they lie a millimetre apart, and a card would otherwise shade the one under it)
desk_ao = ao_card(desk_card, desk_parts, chair_parts + [screen, chair_card])
chair_ao = ao_card(chair_card, chair_parts, desk_parts + [screen, desk_card])
nsrt.write_png(os.path.join(nsrt.ASSETS, "office-desk-shadow.png"),
               np.round(np.hstack([desk_ao, chair_ao]) * 255).astype(np.uint8))
# the cards share one texture: the desk's UVs take the left half, the chair's the right
for card, u0 in ((desk_card, 0.0), (chair_card, 0.5)):
    for d in card.data.uv_layers["UVMap"].data:
        d.uv = (u0 + d.uv.x * 0.5, d.uv.y)
for o in room_objects:
    o.hide_render = False

# ---------------------------------------------------------------------------------------------- export
for o in room_objects:
    bpy.data.objects.remove(o, do_unlink=True)
root = nsrt.link(bpy.data.objects.new("DeskStation", None))
root.matrix_world = S
for node in ("Desk", "Monitor", "Keyboard", "Mouse", "Mug"):
    nsrt.merge(node, parts[node], origin=S, parent=root)
nsrt.parent_to(screen, root, screen.matrix_world.copy())
chair = nsrt.merge("Chair", parts["Chair"], origin=C, parent=root)
nsrt.merge("ChairBack", parts["ChairBack"], origin=HINGE, parent=chair)
nsrt.parent_to(desk_card, root, desk_card.matrix_world.copy())
nsrt.parent_to(chair_card, chair, chair_card.matrix_world.copy())


def anchor(name, world, parent=root):
    e = nsrt.link(bpy.data.objects.new(name, None))
    nsrt.parent_to(e, parent, world)
    return e


anchor("AgentSeat", S @ T(*SEAT))  # office-agent.glb's origin goes here
anchor("TagAnchor", S @ T(0, MON_Y, MON_Z + SCR_H / 2 + 0.05))  # the HUD tag sits on the monitor's top edge
# For a RectAreaLight (SCR_W x SCR_H) standing in for the screen's light on the agent: three lights shine down their
# local -Z, which this node points at the chair.
anchor("GlowAnchor", S @ T(0, MON_Y - 0.03, MON_Z) @ Rz(math.pi))
root.matrix_world = Matrix.Identity(4)  # the station's own origin is the GLB's origin

nsrt.strip_for_export()
nsrt.save_work_blend("office-desk.blend")
nsrt.export_glb(os.path.join(nsrt.ASSETS, "office-desk.glb"))
nsrt.record("desk", deskLightmapPeak=amb_peak, deskGlowPeak=glow_peak)
nsrt.log("desk peaks", amb_peak, glow_peak)
