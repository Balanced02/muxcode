# Night shift, real time: the room shell with its lighting baked into a lightmap.
#   Blender --background --factory-startup --python room.py
# Needs assets/office-city.png (city.py) first: the plate lights the room through the glass during the bake.
# Writes assets/office-room.glb and assets/office-room-lightmap.png, and the lightmap scale into build-info.json.
#
# The layout is the reference still's (designs/agents-view/night-shift/scene.py): a 15 m wide office, one wall of glass
# at the back and a second run on the left (a corner office), columns in front of the glass, dark linear pendants, a
# credenza under the window. What is gone is everything that depends on the agents: desks, monitors and their glow are
# placed live by the app, so the shell is baked with the night alone (moonlight, the window fill, the city).
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

# No __pycache__ next to the sources: a .pyc embeds the absolute path of the file it came from, and a binary
# file is one the privacy check cannot read.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsrt  # noqa: E402
from nsrt import T, Rx, Rz, box, cyl, capsule, ball, plane, frame_from  # noqa: E402

RES = 1024
ROOM_X, Y_FRONT, Y_BACK, CEIL = 7.5, -8.0, 8.0, 3.3
WX0, WX1, WZ0, WZ1 = -6.4, 6.4, 0.45, 3.0  # the back window opening
LY0, LY1 = -3.2, 7.2  # the left glass run
EYE = 1.72  # camera height of the reference overview; the plate's horizon row goes here

scene = nsrt.reset_scene()

# ---------------------------------------------------------------------------------------------- materials
# Albedos are the reference still's. They are very dark on purpose: the room reads by its light, not its paint.
M_FLOOR = nsrt.mat("Floor", (0.028, 0.029, 0.032, 1), 0.2, spec=0.36)
M_WALL = nsrt.mat("Wall", (0.022, 0.023, 0.026, 1), 0.85)
M_CEIL = nsrt.mat("Ceiling", (0.016, 0.017, 0.019, 1), 0.9)
M_FRAME = nsrt.mat("Frame", (0.012, 0.012, 0.014, 1), 0.35, 0.6)
M_LAMP = nsrt.mat("CeilingLight", (0.02, 0.02, 0.022, 1), 0.4, emit=(0.62, 0.72, 1.0, 1), emit_strength=0.04)
M_CRED = nsrt.mat("Credenza", (0.035, 0.034, 0.036, 1), 0.28, coat=0.4)
M_POT = nsrt.mat("PlantPot", (0.05, 0.045, 0.04, 1), 0.7)
M_LEAF = nsrt.mat("Leaf", (0.02, 0.035, 0.022, 1), 0.6)
# The plate: exported as a plain emissive the app binds office-city.png to. During the bake it is swapped for a real
# emitter that reads the plate, so the city's colour reaches the room through the glass.
M_PLATE = nsrt.mat("CityPlate", (0, 0, 0, 1), 1.0, spec=0.0, emit=(1, 1, 1, 1), emit_strength=1.0)


def plate_emitter():
    m = bpy.data.materials.new("city_bake")
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != "OUTPUT_MATERIAL":
            nt.nodes.remove(n)
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(os.path.join(nsrt.ASSETS, "office-city.png"))
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = 2.0
    nt.links.new(tex.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs[0], nt.nodes["Material Output"].inputs["Surface"])
    return m


# ---------------------------------------------------------------------------------------------- shell
def interior_only(o):
    """Delete the faces of a wall box that face out of the room: nobody sees them, and they would take lightmap space."""
    nsrt.realize(o)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    mw = o.matrix_world
    rot = mw.to_3x3()
    kill = []
    for f in bm.faces:
        c = mw @ f.calc_center_median()
        n = (rot @ f.normal).normalized()
        e = 0.01
        if (n.x > 0.5 and c.x > ROOM_X + e) or (n.x < -0.5 and c.x < -ROOM_X - e) or \
           (n.y > 0.5 and c.y > Y_BACK + e) or (n.y < -0.5 and c.y < Y_FRONT - e) or \
           (n.z > 0.5 and c.z > CEIL + e) or (n.z < -0.5 and c.z < -e):
            kill.append(f)
    bmesh.ops.delete(bm, geom=kill, context="FACES")
    bm.to_mesh(o.data)
    bm.free()
    return o


parts = {}  # export node name -> the pieces merged into it after the bake


def add(node, o):
    parts.setdefault(node, []).append(o)
    return o


add("Floor", plane("floor", 2 * ROOM_X, Y_BACK - Y_FRONT, T(0, (Y_BACK + Y_FRONT) / 2, 0), M_FLOOR))
add("Ceiling", plane("ceiling", 2 * ROOM_X, Y_BACK - Y_FRONT, T(0, (Y_BACK + Y_FRONT) / 2, CEIL) @ Rx(math.pi), M_CEIL))
walls = [
    box("wall_l_front", (0.25, LY0 - Y_FRONT, CEIL), T(-ROOM_X - 0.125, (LY0 + Y_FRONT) / 2, CEIL / 2), M_WALL),
    box("wall_l_back", (0.25, Y_BACK - LY1 + 0.25, CEIL), T(-ROOM_X - 0.125, (Y_BACK + 0.25 + LY1) / 2, CEIL / 2), M_WALL),
    box("wall_l_low", (0.25, LY1 - LY0, WZ0), T(-ROOM_X - 0.125, (LY0 + LY1) / 2, WZ0 / 2), M_WALL),
    box("wall_l_top", (0.25, LY1 - LY0, CEIL - WZ1), T(-ROOM_X - 0.125, (LY0 + LY1) / 2, (CEIL + WZ1) / 2), M_WALL),
    box("wall_r", (0.2, Y_BACK - Y_FRONT, CEIL), T(ROOM_X + 0.1, (Y_BACK + Y_FRONT) / 2, CEIL / 2), M_WALL),
    box("wall_b_low", (2 * ROOM_X, 0.25, WZ0), T(0, Y_BACK + 0.125, WZ0 / 2), M_WALL),
    box("wall_b_top", (2 * ROOM_X, 0.25, CEIL - WZ1), T(0, Y_BACK + 0.125, (CEIL + WZ1) / 2), M_WALL),
    box("wall_b_l", (ROOM_X + WX0, 0.25, CEIL), T((-ROOM_X + WX0) / 2, Y_BACK + 0.125, CEIL / 2), M_WALL),
    box("wall_b_r", (ROOM_X - WX1, 0.25, CEIL), T((ROOM_X + WX1) / 2, Y_BACK + 0.125, CEIL / 2), M_WALL),
]
for w in walls:
    add("Walls", interior_only(w))
# the front wall is behind every camera the app uses: it only bounces light, so it gets a quarter of the texels
add("Walls", interior_only(box("wall_front", (2 * ROOM_X, 0.2, CEIL), T(0, Y_FRONT - 0.1, CEIL / 2), M_WALL)))
for x in (-4.6, 4.6):
    add("Walls", box(f"column_{x}", (0.42, 0.42, CEIL), T(x, Y_BACK - 0.6, CEIL / 2), M_WALL))

# window frames: the back run and the left run
add("WindowFrames", box("sill", (WX1 - WX0 + 0.1, 0.4, 0.04), T(0, Y_BACK - 0.05, WZ0 + 0.02), M_FRAME))
for i in range(10):
    x = WX0 + (WX1 - WX0) * i / 9
    add("WindowFrames", box(f"mullion_{i}", (0.07, 0.14, WZ1 - WZ0), T(x, Y_BACK + 0.02, (WZ0 + WZ1) / 2), M_FRAME))
add("WindowFrames", box("transom", (WX1 - WX0, 0.12, 0.06), T(0, Y_BACK + 0.02, 2.45), M_FRAME))
add("WindowFrames", box("head", (WX1 - WX0, 0.14, 0.08), T(0, Y_BACK + 0.02, WZ1), M_FRAME))
for i in range(8):
    y = LY0 + (LY1 - LY0) * i / 7
    add("WindowFrames", box(f"lmullion_{i}", (0.14, 0.07, WZ1 - WZ0), T(-ROOM_X - 0.02, y, (WZ0 + WZ1) / 2), M_FRAME))
add("WindowFrames", box("ltransom", (0.12, LY1 - LY0, 0.06), T(-ROOM_X - 0.02, (LY0 + LY1) / 2, 2.45), M_FRAME))
add("WindowFrames", box("lsill", (0.4, LY1 - LY0, 0.04), T(-ROOM_X + 0.05, (LY0 + LY1) / 2, WZ0 + 0.02), M_FRAME))

# linear pendants: dark bodies with a faint strip underneath (CeilingLight), hung on two wires each
for i, y in enumerate((-4.0, -0.8, 2.4, 5.6)):
    for x in (-2.6, 2.6):
        add("Pendants", box(f"pendant_{i}_{x}", (1.6, 0.08, 0.05), T(x, y, CEIL - 0.55), M_FRAME))
        add("Pendants", box(f"strip_{i}_{x}", (1.52, 0.05, 0.004), T(x, y, CEIL - 0.577), M_LAMP))
        for dx in (-0.7, 0.7):
            add("Pendants", box(f"wire_{i}_{x}_{dx}", (0.006, 0.006, 0.5), T(x + dx, y, CEIL - 0.28), M_FRAME))

# a low credenza under the window, catching the city glow
add("Credenza", box("credenza", (3.2, 0.45, 0.55), T(0, Y_BACK - 0.5, 0.275), M_CRED, bevel=0.01))


def plant(name, x, y, h):
    """A dark potted plant: a silhouette against the glass, so a dozen low-poly leaves are plenty."""
    add("Plants", cyl(f"{name}_pot", 0.2, 0.42, T(x, y, 0.21), M_POT, verts=16))
    rnd = random.Random(sum(map(ord, name)))
    for i in range(14):
        a = rnd.uniform(0, 2 * math.pi)
        tilt = rnd.uniform(0.15, 0.75)
        length = rnd.uniform(0.5, h)
        base = Vector((x, y, 0.4))
        tip = base + Vector((math.cos(a) * math.sin(tilt) * length * 0.7, math.sin(a) * math.sin(tilt) * length * 0.7,
                             math.cos(tilt) * length))
        add("Plants", capsule(f"{name}_stem_{i}", Matrix.Identity(4), base, tip, 0.008, M_LEAF, u=4, v=2))
        mid = base * 0.25 + tip * 0.75
        add("Plants", ball(f"{name}_leaf_{i}", Matrix.Translation(mid) @ frame_from(Vector((0, 0, 0)), tip - base),
                           Vector((0, 0, 0)), 0.1, M_LEAF, (1.0, 0.3, 2.4), u=8, v=5))


plant("plant_l", -5.6, 6.7, 1.7)
plant("plant_r", 6.3, 5.2, 1.4)

# the city beyond both runs of glass (unlit cards; the app binds office-city.png to CityPlate)
PLATE_D, PLATE_W = 30.0, 56.0
PLATE_H = PLATE_W * 768 / 2048
plate_b = plane("CityPlate", PLATE_W, PLATE_H, T(0, Y_BACK + PLATE_D, EYE) @ Rx(math.pi / 2), M_PLATE)
# the same plate, mirrored, beyond the left glass
plate_l = plane("CityPlateLeft", PLATE_W, PLATE_H,
                T(-ROOM_X - PLATE_D, (LY0 + LY1) / 2, EYE) @ Rz(math.pi / 2) @ Rx(math.pi / 2) @ Matrix.Diagonal((-1, 1, 1, 1)),
                M_PLATE)
for p in (plate_b, plate_l):
    nsrt.realize(p)
    p.data.transform(p.matrix_world)  # bake the mirror into the vertices so the node transform is clean
    p.matrix_world = Matrix.Identity(4)
    if p is plate_l:
        p.data.flip_normals()  # the mirror turned its winding around; face the room again

# Haze: the reference still's look is mostly volumetric scattering in front of the glass, which a real-time view cannot
# afford. Six additive cards stand in for it: four parallel to the back window, two along the left run. Their vertex
# colour (COLOR_0) is the falloff alone, white-to-black: dark at the ceiling, brightest at desk height, fading at the
# ends. The app draws them unlit and additive, tinted by manifest look.haze (material Haze).
M_HAZE = bpy.data.materials.new("Haze")
M_HAZE.use_nodes = True
_ca = M_HAZE.node_tree.nodes.new("ShaderNodeVertexColor")
_ca.layer_name = "Col"
M_HAZE.node_tree.links.new(_ca.outputs["Color"], M_HAZE.node_tree.nodes["Principled BSDF"].inputs["Base Color"])


def haze_card(name, w, matrix):
    rows, cols = 6, 7
    me = bpy.data.meshes.new(name)
    verts = [((c / (cols - 1) - 0.5) * w, 0, CEIL * r / (rows - 1)) for r in range(rows) for c in range(cols)]
    faces = [(r * cols + c, r * cols + c + 1, (r + 1) * cols + c + 1, (r + 1) * cols + c)
             for r in range(rows - 1) for c in range(cols - 1)]
    me.from_pydata(verts, [], faces)
    col = me.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    for i, (x, _, z) in enumerate(verts):
        h = z / CEIL  # 0 at the floor, 1 at the ceiling
        v = [(0.0, 0.2), (0.25, 1.0), (0.65, 0.55), (1.0, 0.0)]
        for (h0, a0), (h1, a1) in zip(v, v[1:]):
            if h0 <= h <= h1:
                k = a0 + (a1 - a0) * (h - h0) / (h1 - h0)
        k *= min(1.0, (0.5 - abs(x / w)) / 0.18)  # fade out over the card's last 18% at each end
        col.data[i].color = (k, k, k, 1.0)
    o = nsrt.link(bpy.data.objects.new(name, me))
    o.matrix_world = matrix
    o.data.materials.append(M_HAZE)
    return o


haze = [haze_card(f"haze_b{i}", w, T(0, y, 0)) for i, (y, w) in enumerate(((7.5, 13), (6.2, 13), (4.5, 14), (2.5, 15)))]
haze += [haze_card(f"haze_l{i}", 10, T(x, 2.0, 0) @ Rz(math.pi / 2)) for i, x in enumerate((-7.2, -6.0))]
for h in haze:
    h.hide_render = True  # not in the bake: they stand for light in the air, which the lightmap does not hold

# ---------------------------------------------------------------------------------------------- bake lights
def area(name, matrix, sx, sy, color, power):
    light = bpy.data.lights.new(name, "AREA")
    light.shape = "RECTANGLE"
    light.size, light.size_y = sx, sy
    light.color = color[:3]
    light.energy = power
    return nsrt.link(bpy.data.objects.new(name, light))


sun = bpy.data.lights.new("moon", "SUN")
sun.energy = 0.55
sun.color = (0.55, 0.66, 1.0)
sun.angle = math.radians(1.5)
so = nsrt.link(bpy.data.objects.new("moon", sun))
so.matrix_world = Vector((0.28, -0.78, -0.45)).normalized().to_track_quat("-Z", "Y").to_matrix().to_4x4()
area("window_fill", T(0, Y_BACK - 0.3, 1.7) @ Rx(-math.pi / 2), WX1 - WX0, WZ1 - WZ0, (0.35, 0.45, 0.85), 260)
area("city_warm", T(0, Y_BACK - 0.2, 0.7) @ Rx(-math.pi / 2), WX1 - WX0, 0.4, (1.0, 0.55, 0.35), 60)
area("left_fill", T(-ROOM_X + 0.3, (LY0 + LY1) / 2, 1.7) @ Rz(-math.pi / 2) @ Rx(-math.pi / 2), LY1 - LY0, WZ1 - WZ0,
     (0.35, 0.45, 0.85), 110)
world = bpy.data.worlds.new("night")
world.use_nodes = True
world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.004, 0.005, 0.009, 1)
scene.world = world

bake_plate = plate_emitter()
for p in (plate_b, plate_l):
    p.data.materials[0] = bake_plate

# ---------------------------------------------------------------------------------------------- lightmap
# Plants stay out of the atlas: a hundred tiny leaf and stem islands would each cost a margin for a silhouette that
# reads the same lit live. They get UVMap only, and the manifest binds no lightmap to PlantPot or Leaf.
lit = [o for node, objs in parts.items() if node != "Plants" for o in objs]
for o in [o for objs in parts.values() for o in objs]:
    nsrt.realize(o)
for o in parts["Plants"]:
    nsrt.box_uv0(o)
nsrt.lightmap_uvs(lit, RES, margin_px=4, weights={"ceiling": 0.5, "wall_front": 0.5})
nsrt.use_gpu_cycles(scene, 2048)
arr = nsrt.bake(lit, RES, margin=2)
peak = nsrt.save_lightmap(arr, arr[..., 3] > 0.5, os.path.join(nsrt.ASSETS, "office-room-lightmap.png"))
nsrt.log("room lightmap peak", peak)

# desk.py bakes each desk inside this room, under this light, so the shell and the desks agree
nsrt.save_work_blend("office-room-bake.blend")

for p in (plate_b, plate_l):
    p.data.materials[0] = M_PLATE
    p.data.uv_layers.active = p.data.uv_layers["UVMap"]

# ---------------------------------------------------------------------------------------------- export
root = nsrt.link(bpy.data.objects.new("OfficeRoom", None))
for node, objs in parts.items():
    nsrt.merge(node, objs, parent=root)
haze_node = nsrt.merge("Haze", haze, parent=root)
haze_node.hide_render = False
nsrt.parent_to(plate_b, root, plate_b.matrix_world.copy())
nsrt.parent_to(plate_l, root, plate_l.matrix_world.copy())
nsrt.strip_for_export()
nsrt.save_work_blend("office-room.blend")
nsrt.export_glb(os.path.join(nsrt.ASSETS, "office-room.glb"), vertex_colors=True)
nsrt.record("room", roomLightmapPeak=peak)
