# Night shift: a dark office lit by six monitors, a window onto a blurred city.
# Run headless (render.mjs does this, after it has drawn the monitor textures):
#   Blender --background --factory-startup --python scene.py -- overview|closeup
# Reads and writes designs/exports/agents-view/night-shift/build/ (gitignored): the textures in, <view>_raw.png and
# anchors.json out. Every object is placed with an explicit world matrix (station matrix @ local matrix). Nothing is
# parented, so nothing can be double-offset.
import bpy, bmesh, json, math, os, sys
from mathutils import Matrix, Vector
from bpy_extras.object_utils import world_to_camera_view

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
OUT = os.path.join(ROOT, "designs", "exports", "agents-view", os.path.basename(HERE))
BUILD = os.path.join(OUT, "build")
os.makedirs(BUILD, exist_ok=True)
VIEW = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "overview"
W, H = 1600, 1000

AGENT = {  # DESIGN.md account/agent colours
    "A": "#D97757", "B": "#6A9BCC", "C": "#7FB069", "D": "#C58AF9", "E": "#E3B341", "F": "#4FB3BF",
}


def srgb(hexstr, a=1.0):
    h = hexstr.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return (*lin, a)


def mix(c1, c2, t):
    return tuple(a * (1 - t) + b * t for a, b in zip(c1, c2))


# ---------------------------------------------------------------- scene reset
scene = bpy.context.scene
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
col = scene.collection

# ---------------------------------------------------------------- materials
MATS = {}


def mat(name, base=(0.05, 0.05, 0.05, 1), rough=0.5, metal=0.0, emit=None, emit_strength=0.0, coat=0.0, spec=0.5):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = base
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Specular IOR Level"].default_value = spec
    if coat:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.2
    if emit:
        b.inputs["Emission Color"].default_value = emit
        b.inputs["Emission Strength"].default_value = emit_strength
    MATS[name] = m
    return m


EXPOSURE = 0.15 if VIEW == "overview" else 0.0


def screen_mat(key, strength):
    """A monitor face that shows the app's own token colours.

    Khronos PBR Neutral has a toe that subtracts (min - 6.25 min^2) from dark colours, which crushed the
    DESIGN.md darks (#101216 came out #09020B, the diff-add row #16301F came out a neon #06260F). Add the
    inverse offset here so the texture's colours survive the view transform: for a colour c with
    m = min(c), feed c + (0.4*sqrt(m) - m) when m < 0.04, else c + 0.04; and divide out the exposure."""
    m = bpy.data.materials.new(f"screen_{key}")
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1)
    b.inputs["Roughness"].default_value = 0.12
    b.inputs["Specular IOR Level"].default_value = 0.35
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(os.path.join(BUILD, f"screen_{key}.png"))
    tex.interpolation = "Cubic"

    def math(op, a, b_=None):
        n = nt.nodes.new("ShaderNodeMath")
        n.operation = op
        for i, v in enumerate((a, b_)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                n.inputs[i].default_value = v
            else:
                nt.links.new(v, n.inputs[i])
        return n.outputs[0]

    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(tex.outputs["Color"], sep.inputs[0])
    mn = math("MINIMUM", math("MINIMUM", sep.outputs[0], sep.outputs[1]), sep.outputs[2])
    s = math("SUBTRACT", math("MULTIPLY", math("SQRT", mn), 0.4), mn)
    t = math("LESS_THAN", mn, 0.04)
    add = math("ADD", math("MULTIPLY", t, math("SUBTRACT", s, 0.04)), 0.04)
    comb = nt.nodes.new("ShaderNodeCombineColor")
    for i in range(3):
        nt.links.new(math("ADD", sep.outputs[i], add), comb.inputs[i])
    nt.links.new(comb.outputs[0], b.inputs["Emission Color"])
    b.inputs["Emission Strength"].default_value = strength / (2 ** EXPOSURE)
    return m


def emit_mat(name, color, strength):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        if n.type != "OUTPUT_MATERIAL":
            nt.nodes.remove(n)
    e = nt.nodes.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = color
    e.inputs["Strength"].default_value = strength
    nt.links.new(e.outputs[0], nt.nodes["Material Output"].inputs["Surface"])
    return m


M_FLOOR = None  # built below with a noise-driven roughness


def floor_mat():
    m = bpy.data.materials.new("floor")
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (0.028, 0.029, 0.032, 1)
    b.inputs["Specular IOR Level"].default_value = 0.36
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 3.0
    noise.inputs["Detail"].default_value = 6.0
    ramp = nt.nodes.new("ShaderNodeMapRange")
    ramp.inputs["To Min"].default_value = 0.1
    ramp.inputs["To Max"].default_value = 0.26
    nt.links.new(noise.outputs["Fac"], ramp.inputs["Value"])
    nt.links.new(ramp.outputs["Result"], b.inputs["Roughness"])
    return m


M_WALL = mat("wall", (0.022, 0.023, 0.026, 1), 0.85)
M_CEIL = mat("ceiling", (0.016, 0.017, 0.019, 1), 0.9)
M_FRAME = mat("frame", (0.012, 0.012, 0.014, 1), 0.35, 0.6)
M_DESK = mat("desk", (0.035, 0.034, 0.036, 1), 0.28, 0.0, coat=0.4)
M_DESKLEG = mat("deskleg", (0.02, 0.02, 0.022, 1), 0.35, 0.8)
M_FELT = mat("felt", (0.024, 0.027, 0.032, 1), 0.95)
M_MON = mat("monitor", (0.012, 0.012, 0.013, 1), 0.3, 0.5)
M_OFF = mat("screen_off", (0.004, 0.004, 0.005, 1), 0.06, 0.0, spec=0.7)
M_KEY = mat("keyboard", (0.03, 0.03, 0.033, 1), 0.5)
M_CHAIR = mat("chair", (0.02, 0.021, 0.024, 1), 0.85)
M_CHAIRF = mat("chairframe", (0.03, 0.03, 0.032, 1), 0.3, 0.9)
M_BODY = mat("body", (0.16, 0.165, 0.18, 1), 0.34, 0.0, coat=0.6, spec=0.6)
# In the closeup, agent A is a foreground silhouette: darker and satin, so the monitor stays the subject.
M_BODY_FG = mat("body_fg", (0.055, 0.057, 0.064, 1), 0.42, 0.0, coat=0.35, spec=0.5)
M_MUG = mat("mug", (0.55, 0.53, 0.5, 1), 0.3)
M_PLANTPOT = mat("pot", (0.05, 0.045, 0.04, 1), 0.7)
M_LEAF = mat("leaf", (0.02, 0.035, 0.022, 1), 0.6)


# ---------------------------------------------------------------- geometry helpers
def link(obj):
    col.objects.link(obj)
    return obj


def box(name, size, matrix, material, bevel=0.0):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    bm.to_mesh(me)
    bm.free()
    o = link(bpy.data.objects.new(name, me))
    o.matrix_world = matrix
    o.data.materials.append(material)
    if bevel:
        mod = o.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 3
        mod.limit_method = "ANGLE"
        for p in me.polygons:
            p.use_smooth = True
        o.modifiers.new("wn", "WEIGHTED_NORMAL")
    return o


def cyl(name, r, depth, matrix, material, verts=32):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r, radius2=r, depth=depth)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = len(p.vertices) == 4
    o = link(bpy.data.objects.new(name, me))
    o.matrix_world = matrix
    o.data.materials.append(material)
    return o


def torus(name, R, r, matrix, material):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    segs, rings = 64, 12
    grid = []
    for i in range(segs):
        a = 2 * math.pi * i / segs
        row = []
        for j in range(rings):
            b = 2 * math.pi * j / rings
            row.append(bm.verts.new(((R + r * math.cos(b)) * math.cos(a), (R + r * math.cos(b)) * math.sin(a), r * math.sin(b))))
        grid.append(row)
    for i in range(segs):
        for j in range(rings):
            bm.faces.new((grid[i][j], grid[(i + 1) % segs][j], grid[(i + 1) % segs][(j + 1) % rings], grid[i][(j + 1) % rings]))
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    o = link(bpy.data.objects.new(name, me))
    o.matrix_world = matrix
    o.data.materials.append(material)
    return o


def capsule_mesh(name, r, length, sx=1.0, sy=1.0):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=18, radius=r)
    for v in bm.verts:
        z = v.co.z + (length / 2 if v.co.z > 1e-6 else (-length / 2 if v.co.z < -1e-6 else 0))
        v.co = Vector((v.co.x * sx, v.co.y * sy, z))
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    return me


def frame_from(p1, p2, side=Vector((1, 0, 0))):
    z = (p2 - p1)
    if z.length < 1e-6:
        z = Vector((0, 0, 1))
    z.normalize()
    x = side - z * side.dot(z)
    if x.length < 1e-4:
        x = Vector((0, 1, 0)) - z * z.y
    x.normalize()
    y = z.cross(x)
    R = Matrix((x, y, z)).transposed().to_4x4()
    return R


def capsule(name, S, p1, p2, r, material, sx=1.0, sy=1.0):
    p1, p2 = Vector(p1), Vector(p2)
    me = capsule_mesh(name, r, (p2 - p1).length, sx, sy)
    o = link(bpy.data.objects.new(name, me))
    o.matrix_world = S @ Matrix.Translation((p1 + p2) / 2) @ frame_from(p1, p2)
    o.data.materials.append(material)
    return o


def ball(name, S, p, r, material, scale=(1, 1, 1)):
    me = capsule_mesh(name, r, 0.0)
    o = link(bpy.data.objects.new(name, me))
    o.matrix_world = S @ Matrix.Translation(p) @ Matrix.Diagonal((*scale, 1))
    o.data.materials.append(material)
    return o


def plane(name, w, h, matrix, material):
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [], [(0, 1, 2, 3)])
    me.uv_layers.new(name="UVMap")
    uv = me.uv_layers[0].data
    for i, c in enumerate([(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv[i].uv = c
    o = link(bpy.data.objects.new(name, me))
    o.matrix_world = matrix
    o.data.materials.append(material)
    return o


def T(x, y, z):
    return Matrix.Translation((x, y, z))


def Rz(a):
    return Matrix.Rotation(a, 4, "Z")


def Rx(a):
    return Matrix.Rotation(a, 4, "X")


def area_light(name, matrix, size, size_y, color, power):
    L = bpy.data.lights.new(name, "AREA")
    L.shape = "RECTANGLE"
    L.size, L.size_y = size, size_y
    L.color = color[:3]
    L.energy = power
    o = link(bpy.data.objects.new(name, L))
    o.matrix_world = matrix
    return o


# ---------------------------------------------------------------- room
ROOM_X, Y_FRONT, Y_BACK, CEIL = 7.5, -10.0, 8.0, 3.3
F = box("floor", (2 * ROOM_X, Y_BACK - Y_FRONT, 0.1), T(0, (Y_BACK + Y_FRONT) / 2, -0.05), floor_mat())
box("ceiling", (2 * ROOM_X, Y_BACK - Y_FRONT, 0.1), T(0, (Y_BACK + Y_FRONT) / 2, CEIL + 0.05), M_CEIL)
# left wall: a second run of glass (a corner office), so the closeup looks past monitor A into the city
LY0, LY1 = -3.2, 7.2
box("wall_l_front", (0.25, LY0 - Y_FRONT, CEIL), T(-ROOM_X - 0.125, (LY0 + Y_FRONT) / 2, CEIL / 2), M_WALL)
box("wall_l_back", (0.25, Y_BACK - LY1 + 0.25, CEIL), T(-ROOM_X - 0.125, (Y_BACK + 0.25 + LY1) / 2, CEIL / 2), M_WALL)
box("wall_l_low", (0.25, LY1 - LY0, 0.45), T(-ROOM_X - 0.125, (LY0 + LY1) / 2, 0.225), M_WALL)
box("wall_l_top", (0.25, LY1 - LY0, CEIL - 3.0), T(-ROOM_X - 0.125, (LY0 + LY1) / 2, (CEIL + 3.0) / 2), M_WALL)
for i in range(8):
    y = LY0 + (LY1 - LY0) * i / 7
    box(f"lmullion_{i}", (0.14, 0.07, 2.55), T(-ROOM_X - 0.02, y, 0.45 + 2.55 / 2), M_FRAME)
box("ltransom", (0.12, LY1 - LY0, 0.06), T(-ROOM_X - 0.02, (LY0 + LY1) / 2, 2.45), M_FRAME)
box("wall_r", (0.2, Y_BACK - Y_FRONT, CEIL), T(ROOM_X + 0.1, (Y_BACK + Y_FRONT) / 2, CEIL / 2), M_WALL)
box("wall_front", (2 * ROOM_X, 0.2, CEIL), T(0, Y_FRONT - 0.1, CEIL / 2), M_WALL)
# back wall with a big window opening
WX0, WX1, WZ0, WZ1 = -6.4, 6.4, 0.45, 3.0
box("wall_b_low", (2 * ROOM_X, 0.25, WZ0), T(0, Y_BACK + 0.125, WZ0 / 2), M_WALL)
box("wall_b_top", (2 * ROOM_X, 0.25, CEIL - WZ1), T(0, Y_BACK + 0.125, (CEIL + WZ1) / 2), M_WALL)
box("wall_b_l", (ROOM_X + WX0, 0.25, CEIL), T((-ROOM_X + WX0) / 2, Y_BACK + 0.125, CEIL / 2), M_WALL)
box("wall_b_r", (ROOM_X - WX1, 0.25, CEIL), T((ROOM_X + WX1) / 2, Y_BACK + 0.125, CEIL / 2), M_WALL)
box("sill", (WX1 - WX0 + 0.1, 0.4, 0.04), T(0, Y_BACK - 0.05, WZ0 + 0.02), M_FRAME)
nm = 9
for i in range(nm + 1):
    x = WX0 + (WX1 - WX0) * i / nm
    box(f"mullion_{i}", (0.07, 0.14, WZ1 - WZ0), T(x, Y_BACK + 0.02, (WZ0 + WZ1) / 2), M_FRAME)
box("transom", (WX1 - WX0, 0.12, 0.06), T(0, Y_BACK + 0.02, 2.45), M_FRAME)
box("head", (WX1 - WX0, 0.14, 0.08), T(0, Y_BACK + 0.02, WZ1), M_FRAME)
# structural columns in front of the glass
for x in (-4.6, 4.6):
    box(f"column_{x}", (0.42, 0.42, CEIL), T(x, Y_BACK - 0.6, CEIL / 2), M_WALL)

# city beyond the glass: pre-blurred bokeh skyline on a far emissive plane
sky_m = bpy.data.materials.new("sky")
sky_m.use_nodes = True
nt = sky_m.node_tree
for n in list(nt.nodes):
    if n.type != "OUTPUT_MATERIAL":
        nt.nodes.remove(n)
tex = nt.nodes.new("ShaderNodeTexImage")
tex.image = bpy.data.images.load(os.path.join(BUILD, "screen_sky.png"))
gam = nt.nodes.new("ShaderNodeGamma")
gam.inputs["Gamma"].default_value = 1.35
em = nt.nodes.new("ShaderNodeEmission")
em.inputs["Strength"].default_value = 2.6 if VIEW == "overview" else 1.5
nt.links.new(tex.outputs["Color"], gam.inputs["Color"])
nt.links.new(gam.outputs["Color"], em.inputs["Color"])
nt.links.new(em.outputs[0], nt.nodes["Material Output"].inputs["Surface"])
SKY_D, SKY_W = 34.0, 64.0
SKY_H = SKY_W * 768 / 2048
plane("skyline", SKY_W, SKY_H, T(0, Y_BACK + SKY_D, 1.2 + (0.56 - 0.5) * SKY_H) @ Rx(math.pi / 2), sky_m)
# the same skyline, mirrored, beyond the left glass
plane("skyline_l", SKY_W, SKY_H, T(-ROOM_X - SKY_D, 2.0, 1.2 + (0.56 - 0.5) * SKY_H) @ Rz(math.pi / 2) @ Rx(math.pi / 2) @ Matrix.Diagonal((-1, 1, 1, 1)), sky_m)

# ceiling: dark linear pendants (off) for depth
for i, y in enumerate((-4.0, -0.8, 2.4, 5.6)):
    for x in (-2.6, 2.6):
        box(f"pendant_{i}_{x}", (1.6, 0.08, 0.05), T(x, y, CEIL - 0.55), M_FRAME)
        for dx in (-0.7, 0.7):
            box(f"wire_{i}_{x}_{dx}", (0.005, 0.005, 0.5), T(x + dx, y, CEIL - 0.28), M_FRAME)

# ---------------------------------------------------------------- stations
SPACING = 1.42
ANG = math.radians(52)  # how far each pod turns toward the aisle
PODS = {
    "review": {"center": Vector((-1.62, 1.25, 0)), "f": Vector((-math.sin(ANG), math.cos(ANG), 0)), "keys": ["A", "B", "E"], "k": [-1, 0, 1]},
    "verify": {"center": Vector((1.62, 1.25, 0)), "f": Vector((math.sin(ANG), math.cos(ANG), 0)), "keys": ["C", "F", "D"], "k": [1, 0, -1]},
}
STATION = {}
for pod_name, pod in PODS.items():
    f = pod["f"]
    yaw = math.atan2(-f.x, f.y)
    P = T(*pod["center"]) @ Rz(yaw)
    pod["P"] = P
    # shared bench desk
    length = 3 * SPACING + 0.2
    box(f"{pod_name}_top", (length, 0.82, 0.04), P @ T(0, 0.41, 0.74), M_DESK, bevel=0.008)
    for sx in (-length / 2 + 0.06, length / 2 - 0.06):
        box(f"{pod_name}_leg_{sx}", (0.05, 0.72, 0.72), P @ T(sx, 0.41, 0.36), M_DESKLEG)
    box(f"{pod_name}_beam", (length - 0.1, 0.04, 0.08), P @ T(0, 0.7, 0.62), M_DESKLEG)
    box(f"{pod_name}_divider", (length, 0.035, 0.42), P @ T(0, 0.84, 0.74 + 0.21), M_FELT, bevel=0.01)
    for key, k in zip(pod["keys"], pod["k"]):
        STATION[key] = {"S": P @ T(k * SPACING, 0, 0), "pod": pod_name}

MON_Y, MON_Z, SCR_W, SCR_H = 0.56, 1.17, 0.72, 0.45
_SS = 1.7 if VIEW == "overview" else 1.0  # overview: brighter faces so they read through the haze
SCREEN_STRENGTH = {k: _SS for k in "ABCDE"}


def monitor(key, S, on=True):
    box(f"mon_{key}", (SCR_W + 0.035, 0.03, SCR_H + 0.035), S @ T(0, MON_Y + 0.016, MON_Z), M_MON, bevel=0.006)
    box(f"mon_neck_{key}", (0.05, 0.03, 0.3), S @ T(0, MON_Y + 0.06, 0.92), M_MON)
    box(f"mon_base_{key}", (0.26, 0.2, 0.014), S @ T(0, MON_Y + 0.02, 0.767), M_MON, bevel=0.004)
    scr = S @ T(0, MON_Y - 0.0005, MON_Z) @ Rx(math.pi / 2)
    if on:
        plane(f"screen_{key}", SCR_W, SCR_H, scr, screen_mat(key, SCREEN_STRENGTH[key]))
        c = mix(srgb(AGENT[key]), (1, 1, 1, 1), 0.35)
        gl = area_light(f"glow_{key}", S @ T(0, MON_Y - 0.03, MON_Z) @ Rx(-math.pi / 2), SCR_W, SCR_H, c, 55)
        gl.data.specular_factor = 0.12
        gl.data.volume_factor = 0.4 if VIEW == "overview" else 0.04
        gl.data.spread = math.radians(95)
    else:
        plane(f"screen_{key}", SCR_W, SCR_H, scr, M_OFF)
        ball(f"standby_{key}", S, Vector((0.26, MON_Y - 0.005, MON_Z - SCR_H / 2 - 0.009)), 0.004,
             emit_mat("standby", srgb("#E3B341"), 6.0))
    # keyboard + mouse
    box(f"kb_{key}", (0.42, 0.14, 0.016), S @ T(-0.03, 0.2, 0.768), M_KEY, bevel=0.004)
    box(f"mouse_{key}", (0.06, 0.1, 0.025), S @ T(0.3, 0.2, 0.772), M_KEY, bevel=0.012)


def chair(key, S, y=-0.5, turn=0.0, recline=0.0):
    C = S @ T(0, y, 0) @ Rz(turn)
    box(f"seat_{key}", (0.48, 0.46, 0.07), C @ T(0, 0, 0.46), M_CHAIR, bevel=0.03)
    cyl(f"post_{key}", 0.025, 0.36, C @ T(0, 0, 0.25), M_CHAIRF)
    for i in range(5):
        a = 2 * math.pi * i / 5
        box(f"leg_{key}_{i}", (0.035, 0.3, 0.03), C @ Rz(a) @ T(0, 0.15, 0.07), M_CHAIRF)
        ball(f"caster_{key}_{i}", C @ Rz(a), Vector((0, 0.29, 0.03)), 0.028, M_CHAIRF)
    B = C @ T(0, -0.25, 0.5) @ Rx(-recline)
    box(f"backpost_{key}", (0.05, 0.03, 0.26), B @ T(0, -0.02, 0.1), M_CHAIRF)
    box(f"back_{key}", (0.42, 0.05, 0.22), B @ T(0, 0.0, 0.27), M_CHAIR, bevel=0.022)


# ---------------------------------------------------------------- figures
def figure(key, S, pose, material, collar_col):
    j = pose
    L = lambda p: Vector(p)
    capsule(f"{key}_torso", S, j["pelvis"], j["chest"], 0.13, material, sx=1.28, sy=0.82)
    neck_top = L(j["chest"]) + (L(j["head"]) - L(j["chest"])) * 0.82
    capsule(f"{key}_neck", S, L(j["chest"]) + (L(j["head"]) - L(j["chest"])) * 0.3, neck_top, 0.058, material)
    hx = L(j["head"])
    ball(f"{key}_head", S, hx, 0.1, material, (0.95, 1.02, 1.17))
    # collar ring in the agent colour: the ID you can read from behind
    ncen = L(j["chest"]) * 0.28 + hx * 0.72
    ncen = L(j["chest"]) + (hx - L(j["chest"])).normalized() * 0.13
    torus(f"{key}_collar", 0.062, 0.011, S @ Matrix.Translation(ncen) @ frame_from(L(j["chest"]), hx), collar_col)
    for side in (-1, 1):
        s = "l" if side < 0 else "r"
        sh, el, ha = L(j["sh"]), L(j["el"]), L(j["ha"])
        sh.x *= side; el.x *= side; ha.x *= side
        if "el_" + s in j:
            el = L(j["el_" + s])
        if "ha_" + s in j:
            ha = L(j["ha_" + s])
        ball(f"{key}_sh_{s}", S, sh, 0.068, material)
        capsule(f"{key}_ua_{s}", S, sh, el, 0.05, material)
        capsule(f"{key}_fa_{s}", S, el, ha, 0.042, material)
        ball(f"{key}_hand_{s}", S, ha, 0.045, material, (0.9, 1.25, 0.7))
        hp, kn, ft = L(j["hip"]), L(j["knee"]), L(j["foot"])
        hp.x *= side; kn.x *= side; ft.x *= side
        capsule(f"{key}_th_{s}", S, hp, kn, 0.075, material)
        capsule(f"{key}_sn_{s}", S, kn, ft, 0.058, material)
        capsule(f"{key}_ft_{s}", S, ft, ft + Vector((0, 0.13, -0.02)), 0.04, material)


SEATED = dict(pelvis=(0, -0.5, 0.63), chest=(0, -0.47, 0.9), head=(0, -0.42, 1.23), sh=(0.19, -0.47, 0.99),
              el=(0.24, -0.26, 0.8), ha=(0.12, 0.14, 0.8), hip=(0.1, -0.47, 0.6), knee=(0.12, -0.02, 0.58), foot=(0.13, 0.02, 0.08))
POSES = {
    "A": dict(SEATED),
    "B": dict(SEATED, chest=(0, -0.42, 0.9), head=(0, -0.33, 1.2), el_r=(0.2, -0.04, 0.8), ha_r=(0.06, -0.22, 1.08),
              el_l=(-0.25, -0.2, 0.8), ha_l=(-0.3, 0.16, 0.79)),
    "C": dict(SEATED, chest=(0, -0.38, 0.9), head=(0, -0.26, 1.19), el=(0.25, -0.06, 0.8), ha=(0.11, 0.16, 0.8)),
    "E": dict(SEATED, pelvis=(0, -0.52, 0.63), chest=(0, -0.62, 0.9), head=(0, -0.7, 1.21), sh=(0.19, -0.62, 0.99),
              el=(0.36, -0.66, 1.2), ha=(0.08, -0.76, 1.24), knee=(0.13, -0.05, 0.56), foot=(0.15, 0.3, 0.08)),
    "D": dict(pelvis=(0.1, -0.5, 0.98), chest=(0.1, -0.5, 1.3), head=(0.1, -0.49, 1.66), sh=(0.2, -0.5, 1.43),
              el=(0.25, -0.5, 1.14), ha=(0.26, -0.47, 0.88), hip=(0.1, -0.5, 0.95), knee=(0.11, -0.49, 0.5), foot=(0.12, -0.54, 0.07)),
}


def spawn_mat():
    """Figure D materialising: solid at the feet, dissolving into purple scan bands toward the head."""
    m = bpy.data.materials.new("spawn")
    m.use_nodes = True
    m.surface_render_method = "BLENDED"
    nt = m.node_tree
    out = nt.nodes["Material Output"]
    body = nt.nodes["Principled BSDF"]
    body.inputs["Base Color"].default_value = (0.5, 0.5, 0.53, 1)
    body.inputs["Roughness"].default_value = 0.45
    body.inputs["Emission Color"].default_value = srgb("#C58AF9")
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geo.outputs["Position"], sep.inputs[0])
    # t: 0 below 0.55 m, 1 above 1.55 m
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = 0.55
    mr.inputs["From Max"].default_value = 1.7
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    # scan bands
    wave = nt.nodes.new("ShaderNodeTexWave")
    wave.bands_direction = "Z"
    wave.inputs["Scale"].default_value = 9.0
    wave.inputs["Distortion"].default_value = 0.0
    nt.links.new(geo.outputs["Position"], wave.inputs["Vector"])
    band = nt.nodes.new("ShaderNodeMath"); band.operation = "GREATER_THAN"; band.inputs[1].default_value = 0.55
    nt.links.new(wave.outputs["Fac"], band.inputs[0])
    # emission strength rises with t
    em_s = nt.nodes.new("ShaderNodeMath"); em_s.operation = "MULTIPLY"; em_s.inputs[1].default_value = 1.8
    nt.links.new(mr.outputs["Result"], em_s.inputs[0])
    nt.links.new(em_s.outputs[0], body.inputs["Emission Strength"])
    # alpha: 1 - t * (0.35 + 0.6 * band)
    bm = nt.nodes.new("ShaderNodeMath"); bm.operation = "MULTIPLY_ADD"; bm.inputs[1].default_value = 0.6; bm.inputs[2].default_value = 0.3
    nt.links.new(band.outputs[0], bm.inputs[0])
    tm = nt.nodes.new("ShaderNodeMath"); tm.operation = "MULTIPLY"
    nt.links.new(mr.outputs["Result"], tm.inputs[0]); nt.links.new(bm.outputs[0], tm.inputs[1])
    alpha = nt.nodes.new("ShaderNodeMath"); alpha.operation = "SUBTRACT"; alpha.inputs[0].default_value = 1.0
    nt.links.new(tm.outputs[0], alpha.inputs[1])
    nt.links.new(alpha.outputs[0], body.inputs["Alpha"])
    return m


for key in "ABCDEF":
    S = STATION[key]["S"]
    monitor(key, S, on=(key != "F"))
    collar = emit_mat(f"collar_{key}", srgb(AGENT[key]), 3.0 if VIEW == "closeup" else 7.0)  # softer when it is 1 m from the lens
    if key == "A":
        chair(key, S); figure(key, S, POSES["A"], M_BODY_FG if VIEW == "closeup" else M_BODY, collar)
    elif key == "B":
        chair(key, S, y=-0.46); figure(key, S, POSES["B"], M_BODY, collar)
        box("notebook_B", (0.2, 0.26, 0.012), S @ T(-0.45, 0.25, 0.766) @ Rz(0.3), mat("paper", (0.5, 0.49, 0.46, 1), 0.8))
    elif key == "C":
        chair(key, S, y=-0.44); figure(key, S, POSES["C"], M_BODY, collar)
        cyl("mug_C", 0.042, 0.1, S @ T(0.5, 0.35, 0.81), M_MUG)
    elif key == "E":
        chair(key, S, y=-0.52, recline=math.radians(14)); figure(key, S, POSES["E"], M_BODY, collar)
        cyl("mug_E", 0.042, 0.1, S @ T(-0.42, 0.3, 0.81), M_MUG)
    elif key == "D":
        chair(key, S @ T(0.1, 0, 0), y=-0.1)
        figure(key, S, POSES["D"], spawn_mat(), collar)
        # spawn ring on the floor + a soft light column
        ring = emit_mat("ring_D", srgb("#C58AF9"), 14.0)
        torus("ring_D_outer", 0.42, 0.011, S @ T(0.1, -0.5, 0.012), ring)
        torus("ring_D_inner", 0.3, 0.006, S @ T(0.1, -0.5, 0.01), emit_mat("ring_D2", srgb("#C58AF9"), 6.0))
        beam = bpy.data.materials.new("beam_D")
        beam.use_nodes = True
        beam.surface_render_method = "BLENDED"
        bnt = beam.node_tree
        for n in list(bnt.nodes):
            if n.type != "OUTPUT_MATERIAL":
                bnt.nodes.remove(n)
        tr = bnt.nodes.new("ShaderNodeBsdfTransparent")
        ems = bnt.nodes.new("ShaderNodeEmission")
        ems.inputs["Color"].default_value = srgb("#C58AF9")
        geo = bnt.nodes.new("ShaderNodeNewGeometry")
        sep = bnt.nodes.new("ShaderNodeSeparateXYZ")
        bnt.links.new(geo.outputs["Position"], sep.inputs[0])
        fade = bnt.nodes.new("ShaderNodeMapRange")
        fade.inputs["From Min"].default_value = 0.0
        fade.inputs["From Max"].default_value = 2.6
        fade.inputs["To Min"].default_value = 0.9
        fade.inputs["To Max"].default_value = 0.0
        bnt.links.new(sep.outputs["Z"], fade.inputs["Value"])
        lw = bnt.nodes.new("ShaderNodeLayerWeight")
        lw.inputs["Blend"].default_value = 0.5
        inv = bnt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
        bnt.links.new(lw.outputs["Facing"], inv.inputs[1])
        sq = bnt.nodes.new("ShaderNodeMath"); sq.operation = "POWER"; sq.inputs[1].default_value = 2.5
        bnt.links.new(inv.outputs[0], sq.inputs[0])
        fac = bnt.nodes.new("ShaderNodeMath"); fac.operation = "MULTIPLY"
        bnt.links.new(fade.outputs["Result"], fac.inputs[0]); bnt.links.new(sq.outputs[0], fac.inputs[1])
        fac2 = bnt.nodes.new("ShaderNodeMath"); fac2.operation = "MULTIPLY"; fac2.inputs[1].default_value = 0.4
        bnt.links.new(fac.outputs[0], fac2.inputs[0])
        fac = fac2
        bnt.links.new(fac.outputs[0], ems.inputs["Strength"])
        add = bnt.nodes.new("ShaderNodeAddShader")
        bnt.links.new(tr.outputs[0], add.inputs[0]); bnt.links.new(ems.outputs[0], add.inputs[1])
        bnt.links.new(add.outputs[0], bnt.nodes["Material Output"].inputs["Surface"])
        me = bpy.data.meshes.new("beam")
        bm_ = bmesh.new()
        bmesh.ops.create_cone(bm_, cap_ends=False, segments=48, radius1=0.38, radius2=0.38, depth=2.6)
        bm_.to_mesh(me); bm_.free()
        for p in me.polygons:
            p.use_smooth = True
        ob = link(bpy.data.objects.new("beam_D", me))
        ob.matrix_world = S @ T(0.1, -0.5, 1.3)
        ob.data.materials.append(beam)
        spot = bpy.data.lights.new("spot_D", "SPOT")
        spot.energy = 900
        spot.color = srgb("#C58AF9")[:3]
        spot.spot_size = math.radians(24)
        spot.spot_blend = 0.5
        spot.shadow_soft_size = 0.05
        so = link(bpy.data.objects.new("spot_D", spot))
        so.matrix_world = S @ T(0.1, -0.5, CEIL - 0.05)
    elif key == "F":
        chair(key, S, y=-0.3, turn=math.radians(4))

# ---------------------------------------------------------------- props
def plant(name, x, y, h=1.5):
    cyl(f"{name}_pot", 0.2, 0.42, T(x, y, 0.21), M_PLANTPOT)
    import random
    rnd = random.Random(hash(name) & 0xffff)
    for i in range(22):
        a = rnd.uniform(0, 2 * math.pi)
        tilt = rnd.uniform(0.15, 0.75)
        L_ = rnd.uniform(0.5, h)
        base = Vector((x, y, 0.4))
        tip = base + Vector((math.cos(a) * math.sin(tilt) * L_ * 0.7, math.sin(a) * math.sin(tilt) * L_ * 0.7, math.cos(tilt) * L_))
        capsule(f"{name}_stem_{i}", Matrix.Identity(4), base, tip, 0.008, M_LEAF)
        mid = base * 0.25 + tip * 0.75
        ball(f"{name}_leaf_{i}", Matrix.Translation(mid) @ frame_from(Vector((0, 0, 0)), tip - base), Vector((0, 0, 0)), 0.1, M_LEAF, (1.0, 0.3, 2.4))


plant("plant_l", -5.6, 6.7, 1.7)
plant("plant_r", 6.3, 5.2, 1.4)
# a low credenza under the window, catching the city glow
box("credenza", (3.2, 0.45, 0.55), T(0, Y_BACK - 0.5, 0.275), M_DESK, bevel=0.01)

# ---------------------------------------------------------------- lights
# moonlight / city glow through the glass: casts mullion shadows through the haze
sun = bpy.data.lights.new("moon", "SUN")
sun.energy = 0.55
sun.color = (0.55, 0.66, 1.0)
sun.angle = math.radians(1.5)
so = link(bpy.data.objects.new("moon", sun))
d = Vector((0.28, -0.78, -0.45)).normalized()
so.matrix_world = d.to_track_quat("-Z", "Y").to_matrix().to_4x4()
# broad cool fill from the window itself
area_light("window_fill", T(0, Y_BACK - 0.3, 1.7) @ Rx(-math.pi / 2), WX1 - WX0, WZ1 - WZ0, (0.35, 0.45, 0.85, 1), 260)
# warm city bounce low on the window
area_light("city_warm", T(0, Y_BACK - 0.2, 0.7) @ Rx(-math.pi / 2), WX1 - WX0, 0.4, (1.0, 0.55, 0.35, 1), 60)
# ---------------------------------------------------------------- haze
vol = bpy.data.materials.new("haze")
vol.use_nodes = True
vnt = vol.node_tree
for n in list(vnt.nodes):
    if n.type != "OUTPUT_MATERIAL":
        vnt.nodes.remove(n)
pv = vnt.nodes.new("ShaderNodeVolumePrincipled")
pv.inputs["Density"].default_value = 0.035 if VIEW == "overview" else 0.014
pv.inputs["Anisotropy"].default_value = 0.35
pv.inputs["Color"].default_value = (0.85, 0.88, 1.0, 1)
vnt.links.new(pv.outputs[0], vnt.nodes["Material Output"].inputs["Volume"])
box("haze", (2 * ROOM_X - 0.1, Y_BACK - Y_FRONT - 0.1, CEIL - 0.05), T(0, (Y_BACK + Y_FRONT) / 2, CEIL / 2), vol)

# ---------------------------------------------------------------- world
world = bpy.data.worlds.new("night")
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs["Color"].default_value = (0.004, 0.005, 0.009, 1)
bg.inputs["Strength"].default_value = 1.0
scene.world = world

# ---------------------------------------------------------------- camera
cam_d = bpy.data.cameras.new("cam")
cam = link(bpy.data.objects.new("cam", cam_d))
scene.camera = cam
cam_d.sensor_fit = "HORIZONTAL"
cam_d.sensor_width = 36
cam_d.clip_start = 0.05
cam_d.clip_end = 200
cam_d.dof.use_dof = True


def look(loc, target, roll=0.0):
    loc, target = Vector(loc), Vector(target)
    q = (target - loc).to_track_quat("-Z", "Y")
    cam.matrix_world = Matrix.Translation(loc) @ q.to_matrix().to_4x4() @ Matrix.Rotation(roll, 4, "Z")


if VIEW == "overview":
    cam_d.lens = 27
    look((0.15, -5.3, 1.72), (0.0, 2.4, 0.95))
    focus = STATION["B"]["S"] @ Vector((0, 0.2, 1.0))
    cam_d.dof.focus_distance = (focus - cam.matrix_world.translation).length
    cam_d.dof.aperture_fstop = 2.8
else:
    SA = STATION["A"]["S"]
    # Over A's right shoulder, a step back on a long lens: the screen is near-frontal (legible diff, little
    # keystone) and A's head, neck and collar sit clear of it in the lower left. Values are in station-A
    # space: cam xyz, target xyz, lens mm, shift_y. NS_CAM overrides them for camera work (with NS_PROBE=1).
    cv = [float(v) for v in os.environ.get("NS_CAM", "1.3,-2.4,2.0,-0.1,0.56,1.1,88,-0.02").split(",")]
    cam_d.lens = cv[6]
    cam_d.shift_y = cv[7]
    cam_loc = SA @ Vector(cv[0:3])
    tgt = SA @ Vector(cv[3:6])
    look(cam_loc, tgt)
    cam_d.dof.focus_distance = (SA @ Vector((0, MON_Y, MON_Z)) - cam_loc).length
    cam_d.dof.aperture_fstop = 2.8

# ---------------------------------------------------------------- render settings
r = scene.render
r.engine = "BLENDER_EEVEE"
r.resolution_x, r.resolution_y, r.resolution_percentage = W, H, 100
r.film_transparent = False
r.image_settings.file_format = "PNG"
r.image_settings.color_depth = "8"
e = scene.eevee
e.taa_render_samples = 96
e.use_raytracing = True
e.ray_tracing_method = "SCREEN"
e.ray_tracing_options.resolution_scale = "1"
e.use_shadows = True
e.shadow_pool_size = "1024"
e.shadow_ray_count = 2
e.shadow_step_count = 8
e.use_volumetric_shadows = True
e.volumetric_tile_size = "4"
e.volumetric_samples = 96
e.volumetric_end = 40.0
e.volumetric_light_clamp = 0.0
e.use_fast_gi = True
e.bokeh_max_size = 60
for vt in ("Khronos PBR Neutral", "AgX", "Filmic"):
    try:
        scene.view_settings.view_transform = vt
        break
    except TypeError:
        continue
scene.view_settings.look = "None"
scene.view_settings.exposure = EXPOSURE
print("NS: view transform", scene.view_settings.view_transform)

# ---------------------------------------------------------------- anchors for the HUD
bpy.context.view_layer.update()


def px(p):
    v = world_to_camera_view(scene, cam, p)
    return [round(v.x * W, 1), round((1 - v.y) * H, 1), round(v.z, 3)]


anchors_path = os.path.join(BUILD, "anchors.json")
anchors = json.load(open(anchors_path)) if os.path.exists(anchors_path) else {}
view = {}
for key in "ABCDEF":
    S = STATION[key]["S"]
    view[key] = {
        "monitorTop": px(S @ Vector((0, MON_Y, MON_Z + SCR_H / 2 + 0.03))),
        "screen": [px(S @ Vector((sx * SCR_W / 2, MON_Y, MON_Z + sz * SCR_H / 2))) for sx, sz in ((-1, 1), (1, 1), (1, -1), (-1, -1))],
        "floor": px(S @ Vector((0, -0.5, 0))),
        "head": px(S @ Vector(POSES.get(key, SEATED)["head"])),
        "pod": STATION[key]["pod"],
    }
for pod_name, pod in PODS.items():
    view["pod_" + pod_name] = px(pod["P"] @ Vector((0, -1.25, 0.0)))
anchors[VIEW] = view
if os.environ.get("NS_PROBE"):  # print projections for camera work, skip the render and the anchors file
    SA = STATION["A"]["S"]
    print("NS: probe screenA", view["A"]["screen"])
    print("NS: probe headA", px(SA @ Vector(POSES["A"]["head"])), "shoulderR", px(SA @ Vector((0.19, -0.47, 0.99))),
          "collarA", px(SA @ Vector((0, -0.46, 1.03))))
    sys.exit(0)
json.dump(anchors, open(anchors_path, "w"), indent=1)

r.filepath = os.path.join(BUILD, f"{VIEW}_raw.png")
bpy.ops.render.render(write_still=True)
print("NS: saved", r.filepath)
