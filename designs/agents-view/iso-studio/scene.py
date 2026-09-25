# iso-studio: a design sample (still concept) of MuxCode's Agents tab as an isometric studio.
# Run:  Blender --background --factory-startup --python scene.py [-- overview|closeup]   (or: node render.mjs, which runs all steps)
# Reads build/tex/screen_*.png and writes build/base_overview.png, build/base_closeup.png and build/anchors.json under
# designs/exports/agents-view/iso-studio/ (gitignored); render.mjs composes the final PNGs.
#
# Every object is built directly at WORLD coordinates (obj.matrix_world = M), never parented, so nothing can be
# double-offset (the bug that floated monitors above desks in an earlier spike).
import bpy, bmesh, math, os, json, sys
from mathutils import Vector, Matrix
from bpy_extras.object_utils import world_to_camera_view

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
OUT = os.path.join(ROOT, "designs", "exports", "agents-view", os.path.basename(HERE))
BUILD = os.path.join(OUT, "build")
os.makedirs(BUILD, exist_ok=True)
FONTS = os.path.join(ROOT, "node_modules/@expo-google-fonts")
FONT_SANS = os.path.join(FONTS, "geist/600SemiBold/Geist_600SemiBold.ttf")
FONT_MONO = os.path.join(FONTS, "geist-mono/500Medium/GeistMono_500Medium.ttf")
TEX = os.path.join(BUILD, "tex")
ONLY = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else "both"

W, H = 1600, 1000
CU_YAW, CU_DOWN, CU_SCALE, CU_AT = 16.0, 9.0, 3.05, (715, 470)
rad = math.radians
T = Matrix.Translation
def Rz(a): return Matrix.Rotation(a, 4, "Z")
def Rx(a): return Matrix.Rotation(a, 4, "X")
def Ry(a): return Matrix.Rotation(a, 4, "Y")
def S(x, y, z): return Matrix.Diagonal((x, y, z, 1.0))

# ---------------------------------------------------------------- reset
for ob in list(bpy.data.objects):
    bpy.data.objects.remove(ob, do_unlink=True)
scene = bpy.context.scene
coll = scene.collection

# ---------------------------------------------------------------- colour + materials
def lin(h):
    h = h.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255.0
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (out[0], out[1], out[2], 1.0)

def mix_hex(a, b, t):
    a, b = a.lstrip("#"), b.lstrip("#")
    return "#" + "".join("%02x" % round(int(a[i:i+2], 16) * (1 - t) + int(b[i:i+2], 16) * t) for i in (0, 2, 4))

def new_mat(name):
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    return m

def mat(name, col, rough=0.5, metal=0.0, emit=None, estr=0.0, coat=0.0, spec=0.5):
    m = new_mat(name)
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = lin(col)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Specular IOR Level"].default_value = spec
    if coat:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.15
    if emit:
        b.inputs["Emission Color"].default_value = lin(emit)
        b.inputs["Emission Strength"].default_value = estr
    return m

def emit_mat(name, col, strength):
    m = new_mat(name)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    e = nt.nodes.new("ShaderNodeEmission")
    e.inputs["Color"].default_value = lin(col)
    e.inputs["Strength"].default_value = strength
    nt.links.new(e.outputs[0], out.inputs[0])
    return m

def screen_mat(name, img_path, strength=1.0):
    m = new_mat(name)
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(img_path)
    tex.interpolation = "Cubic"
    b.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1.0)
    b.inputs["Roughness"].default_value = 0.32
    b.inputs["Specular IOR Level"].default_value = 0.25
    nt.links.new(tex.outputs["Color"], b.inputs["Emission Color"])
    b.inputs["Emission Strength"].default_value = strength
    return m

AG = {"A": "#D97757", "B": "#6A9BCC", "C": "#7FB069", "D": "#C58AF9", "E": "#E3B341", "F": "#4FB3BF"}

M_SLAB = mat("slab", "#4A4D54", 0.85)
M_SLAB_SIDE = mat("slab_side", "#2A2C31", 0.8)
M_RUG_R = mat("rug_r", "#57534F", 0.95)
M_RUG_V = mat("rug_v", "#4C535C", 0.95)
M_RUG_EDGE = mat("rug_edge", "#7B7E84", 0.9)
M_OAK = mat("oak", "#C9A27A", 0.42, coat=0.25)
M_LEG = mat("leg", "#D9D6D0", 0.35, metal=0.1)
M_DARKMETAL = mat("darkmetal", "#2A2C31", 0.38, metal=0.55)
M_BEZEL = mat("bezel", "#141619", 0.35)
M_MON_BACK = mat("monback", "#2F3237", 0.4, metal=0.3)
M_ALU = mat("alu", "#9A9DA3", 0.3, metal=0.9)
M_KEYS = mat("keys", "#E6E4DF", 0.5)
M_KEYCAP = mat("keycap", "#CFCCC6", 0.55)
M_ROBOT = mat("robot", "#EFEDE9", 0.32, coat=0.4)
M_JOINT = mat("joint", "#2E3136", 0.45)
M_PAD = mat("pad", "#2A2C31", 0.5, metal=0.2)
M_POT = mat("pot", "#E6E1D9", 0.6)
M_POT2 = mat("pot2", "#C27A5A", 0.7)
M_LEAF = mat("leaf", "#5E9C6B", 0.7)
M_LEAF2 = mat("leaf2", "#7FB069", 0.7)
M_LEAF3 = mat("leaf3", "#3F7A55", 0.75)
M_SOIL = mat("soil", "#3A2E27", 0.9)
M_TEXT = mat("floortext", "#AFB1B6", 0.8)
M_MUG = mat("mug", "#E9E6E0", 0.45)
M_BOOK1 = mat("book1", "#6A9BCC", 0.7)
M_BOOK2 = mat("book2", "#E3B341", 0.7)
M_BOOK3 = mat("book3", "#E9E6E0", 0.7)

def accent_mats(k):
    c = AG[k]
    return {
        "glow": emit_mat(f"glow_{k}", c, 4.0),
        "soft": mat(f"accent_{k}", c, 0.35, emit=c, estr=0.9),
        "visor": mat(f"visor_{k}", mix_hex(c, "#101216", 0.35), 0.2, emit=c, estr=1.1, coat=1.0),
        "eye": emit_mat(f"eye_{k}", mix_hex(c, "#FFFFFF", 0.75), 6.0),
    }

# ---------------------------------------------------------------- geometry helpers (world-space only)
def put(name, me, material, M, smooth=True):
    if smooth:
        me.shade_smooth()
    ob = bpy.data.objects.new(name, me)
    if material is not None:
        ob.data.materials.append(material)
    coll.objects.link(ob)
    ob.matrix_world = M
    return ob

def bm_to_mesh(name, bm):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me

def bevel(ob, width, seg=4, angle=None):
    md = ob.modifiers.new("bevel", "BEVEL")
    md.width = width
    md.segments = seg
    if angle is None:
        md.limit_method = "NONE"
    else:
        md.limit_method = "ANGLE"
        md.angle_limit = rad(angle)
    md.harden_normals = True
    return md

def rbox(name, size, M, material, bev=0.02, seg=4):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    ob = put(name, bm_to_mesh(name, bm), material, M)
    if bev > 0:
        bevel(ob, min(bev, min(size) * 0.49), seg)
    return ob

def cyl(name, r, h, M, material, bev=0.0, seg=48, r2=None):
    """Cylinder along local Z, centred at origin."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=h)
    ob = put(name, bm_to_mesh(name, bm), material, M)
    ob.data.set_sharp_from_angle(angle=rad(40))
    if bev > 0:
        bevel(ob, bev, 3, angle=40)
    return ob

def ellipsoid(name, rx, ry, rz, M, material, us=48, vs=24):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=us, v_segments=vs, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector((rx, ry, rz)), verts=bm.verts)
    return put(name, bm_to_mesh(name, bm), material, M)

def capsule(name, r, length, M, material):
    """Capsule along local Z from z=-length/2 to z=+length/2 (spherical caps included)."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=17, radius=r)
    half = max(length / 2 - r, 0.0)
    for v in bm.verts:
        v.co.z += half if v.co.z >= 0 else -half
    return put(name, bm_to_mesh(name, bm), material, M)

def torus(name, R, r, M, material, seg=64, rseg=16, arc=2 * math.pi):
    bm = bmesh.new()
    closed = abs(arc - 2 * math.pi) < 1e-6
    n = seg if closed else seg + 1
    rings = []
    for i in range(n):
        a = arc * i / seg
        ring = []
        for j in range(rseg):
            b = 2 * math.pi * j / rseg
            d = R + r * math.cos(b)
            ring.append(bm.verts.new((d * math.cos(a), d * math.sin(a), r * math.sin(b))))
        rings.append(ring)
    for i in range(seg if closed else seg):
        r0, r1 = rings[i], rings[(i + 1) % n]
        for j in range(rseg):
            bm.faces.new((r0[j], r1[j], r1[(j + 1) % rseg], r0[(j + 1) % rseg]))
    return put(name, bm_to_mesh(name, bm), material, M)

def roundrect_prism(name, w, d, h, r, M, material, seg=10, bev=0.02):
    """Rounded-rectangle slab, footprint w x d centred at origin, from z=0 to z=h."""
    bm = bmesh.new()
    pts = []
    for cx, cy, a0 in ((w/2 - r, d/2 - r, 0), (-w/2 + r, d/2 - r, 90), (-w/2 + r, -d/2 + r, 180), (w/2 - r, -d/2 + r, 270)):
        for i in range(seg + 1):
            a = rad(a0 + 90 * i / seg)
            pts.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    bot = [bm.verts.new((x, y, 0)) for x, y in pts]
    top = [bm.verts.new((x, y, h)) for x, y in pts]
    bm.faces.new(list(reversed(bot)))
    bm.faces.new(top)
    for i in range(len(pts)):
        j = (i + 1) % len(pts)
        bm.faces.new((bot[i], bot[j], top[j], top[i]))
    ob = put(name, bm_to_mesh(name, bm), material, M)
    ob.data.set_sharp_from_angle(angle=rad(40))  # keep caps flat; smooth only the rounded corners
    if bev > 0:
        bevel(ob, bev, 4, angle=50)
    return ob

def uv_plane(name, w, h, M, material):
    """Plane in local XZ, facing -Y, UV 0..1."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-w/2, 0, -h/2), (w/2, 0, -h/2), (w/2, 0, h/2), (-w/2, 0, h/2)], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name="UVMap")
    for li, co in zip(range(4), [(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv.data[li].uv = co
    return put(name, me, material, M, smooth=False)

def text_obj(name, body, font_path, size, M, material, extrude=0.004, spacing=1.0, align="LEFT"):
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = body
    cu.font = bpy.data.fonts.load(font_path, check_existing=True)
    cu.size = size
    cu.extrude = extrude
    cu.space_character = spacing
    cu.align_x = align
    ob = bpy.data.objects.new(name, cu)
    ob.data.materials.append(material)
    coll.objects.link(ob)
    ob.matrix_world = M
    return ob

def arc_curve(name, radius, a0, a1, thick, M, material, n=16):
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth = thick
    cu.bevel_resolution = 3
    cu.use_fill_caps = True
    sp = cu.splines.new("POLY")
    sp.points.add(n - 1)
    for i in range(n):
        a = a0 + (a1 - a0) * i / (n - 1)
        sp.points[i].co = (radius * math.cos(a), 0.0, radius * math.sin(a), 1.0)
    ob = bpy.data.objects.new(name, cu)
    ob.data.materials.append(material)
    coll.objects.link(ob)
    ob.matrix_world = M
    return ob

def look_dir(d):
    """Z-rotation so that local +Y points along world direction d (x, y)."""
    return math.atan2(-d[0], d[1])

# ---------------------------------------------------------------- studio floor
SLAB_W, SLAB_D = 10.6, 8.3
SLAB_C = Vector((0.0, -0.45, 0.0))
roundrect_prism("slab", SLAB_W, SLAB_D, 0.42, 0.7, T(SLAB_C + Vector((0, 0, -0.42))), M_SLAB_SIDE, bev=0.0)
roundrect_prism("slab_top", SLAB_W - 0.02, SLAB_D - 0.02, 0.05, 0.69, T(SLAB_C + Vector((0, 0, -0.05))), M_SLAB, bev=0.04)

ROW_Y = {"R": 1.95, "V": -2.4}
DESK_X = [-3.0, 0.0, 3.0]
for key, y in ROW_Y.items():
    rug_mat = M_RUG_R if key == "R" else M_RUG_V
    cy = y - 0.47
    roundrect_prism(f"rugedge_{key}", 9.08, 2.62, 0.012, 0.47, T((0, cy, 0.0)), M_RUG_EDGE, bev=0.0)
    roundrect_prism(f"rug_{key}", 9.0, 2.54, 0.022, 0.43, T((0, cy, 0.0)), rug_mat, bev=0.008)

# floor lettering, lying flat, reading along +X (down-right on screen)
# floor lettering at the left end of each pod, lying flat and reading along +Y (up-right on screen)
text_obj("label_R", "REVIEW", FONT_SANS, 0.36, T((-4.62, ROW_Y["R"] - 1.62, 0.024)) @ Rz(rad(90)), M_TEXT, extrude=0.002, spacing=1.3)
text_obj("label_V", "VERIFY", FONT_SANS, 0.36, T((-4.62, ROW_Y["V"] - 1.62, 0.024)) @ Rz(rad(90)), M_TEXT, extrude=0.002, spacing=1.3)

# ---------------------------------------------------------------- workstation pieces
DESK_H = 0.74
MON_ROT = rad(15)
anchors = {}

def desk(name, x, y):
    top_t = 0.06
    rbox(f"{name}_top", (2.0, 0.95, top_t), T((x, y, DESK_H - top_t / 2)), M_OAK, bev=0.025)
    # legs inset (LEG_X, not the desk ends): at x±0.9 the front-left leg projected straight under the hovering robot
    # and read as a pole it was perched on
    LEG_X = 0.62
    for sx in (-1, 1):
        for sy in (-1, 1):
            cyl(f"{name}_leg{sx}{sy}", 0.026, DESK_H - top_t, T((x + sx * LEG_X, y + sy * 0.36, (DESK_H - top_t) / 2)), M_LEG, seg=20)
    rbox(f"{name}_apron", (2 * LEG_X + 0.06, 0.76, 0.05), T((x, y, DESK_H - top_t - 0.025)), M_LEG, bev=0.012)

def monitor(name, x, y, screen_png, k):
    """Returns (world matrix of screen centre, screen w, screen h)."""
    base = T((x, y, DESK_H)) @ Rz(MON_ROT)
    sw, sh = 1.30, 0.8125
    zc = 0.20 + 0.44
    rbox(f"{name}_foot", (0.40, 0.26, 0.022), base @ T((0, 0.06, 0.011)), M_ALU, bev=0.01)
    rbox(f"{name}_neck", (0.09, 0.035, 0.46), base @ T((0, 0.13, 0.24)) @ Rx(rad(-8)), M_ALU, bev=0.012)
    rbox(f"{name}_body", (sw + 0.07, 0.045, sh + 0.07), base @ T((0, 0.0, zc)), M_BEZEL, bev=0.025)
    rbox(f"{name}_back", (sw - 0.2, 0.05, sh - 0.25), base @ T((0, 0.04, zc)), M_MON_BACK, bev=0.02)
    Ms = base @ T((0, -0.0235, zc))
    uv_plane(f"{name}_screen", sw, sh, Ms, screen_mat(f"scr_{name}", screen_png, 1.0))
    return Ms, sw, sh

def keyboard(name, x, y, rot=0.0):
    M = T((x, y, DESK_H)) @ Rz(rot)
    rbox(f"{name}_kb", (0.62, 0.2, 0.022), M @ T((0, 0, 0.011)), M_KEYS, bev=0.008)
    for r in range(4):
        rbox(f"{name}_keys{r}", (0.56, 0.028, 0.008), M @ T((0, -0.066 + r * 0.044, 0.025)), M_KEYCAP, bev=0.003, seg=2)

def pad(name, x, y, k, lit=True):
    cyl(f"{name}_pad", 0.44, 0.04, T((x, y, 0.02)), M_PAD, bev=0.012)
    ring_m = emit_mat(f"ring_{name}", AG[k], 3.0) if lit else mat(f"ring_{name}", "#44474D", 0.6)
    torus(f"{name}_ring", 0.37, 0.013, T((x, y, 0.042)), ring_m, rseg=10)

def mug(name, x, y, col_mat):
    cyl(f"{name}_mug", 0.05, 0.1, T((x, y, DESK_H + 0.05)), col_mat, bev=0.006)
    torus(f"{name}_handle", 0.03, 0.009, T((x + 0.055, y, DESK_H + 0.055)) @ Rx(rad(90)), col_mat, seg=24, rseg=8)
    cyl(f"{name}_coffee", 0.043, 0.004, T((x, y, DESK_H + 0.098)), mat(f"coffee_{name}", "#3B2A20", 0.2), seg=24)

def plant(name, x, y, scale=1.0, pot=None, tall=False):
    import random
    pm = pot or M_POT
    h = 0.42 * scale
    cyl(f"{name}_pot", 0.2 * scale, h, T((x, y, h / 2)), pm, bev=0.03 * scale, r2=0.24 * scale)
    cyl(f"{name}_soil", 0.215 * scale, 0.01, T((x, y, h - 0.02)), M_SOIL, seg=32)
    rnd = random.Random(sum(map(ord, name)))
    if tall:
        trunk_h = 1.05 * scale
        cyl(f"{name}_trunk", 0.03 * scale, trunk_h, T((x, y, h + trunk_h / 2 - 0.02)), mat(f"trunk_{name}", "#6B5140", 0.8), seg=12)
        crown = [(0, 0, 0.0, 0.34), (0.22, 0.05, -0.12, 0.25), (-0.2, 0.1, -0.1, 0.24), (0.05, -0.22, -0.08, 0.24), (-0.05, 0.2, 0.18, 0.22), (0.12, -0.05, 0.24, 0.2)]
        cz = h + trunk_h + 0.05 * scale
        for i, (dx, dy, dz, r) in enumerate(crown):
            bm = bmesh.new()
            bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r * scale)
            put(f"{name}_leaf{i}", bm_to_mesh(f"{name}_leaf{i}", bm), [M_LEAF, M_LEAF2, M_LEAF3][i % 3],
                T((x + dx * scale, y + dy * scale, cz + dz * scale)) @ Rz(rnd.uniform(0, 3)), smooth=False)
    else:
        for i in range(7):
            a = 2 * math.pi * i / 7 + rnd.uniform(-0.3, 0.3)
            rr = (0.12 if i else 0.0) * scale
            zz = h + (0.14 + rnd.uniform(0.0, 0.12) + (0.14 if i == 0 else 0)) * scale
            sz = rnd.uniform(0.15, 0.2) * scale
            bm = bmesh.new()
            bmesh.ops.create_icosphere(bm, subdivisions=1, radius=sz)
            put(f"{name}_leaf{i}", bm_to_mesh(f"{name}_leaf{i}", bm), [M_LEAF, M_LEAF2, M_LEAF3][i % 3],
                T((x + rr * math.cos(a), y + rr * math.sin(a), zz)) @ Rz(rnd.uniform(0, 3)) @ Rx(rnd.uniform(0, 1)), smooth=False)

# ---------------------------------------------------------------- the robot
def robot(k, pos, facing, pose, dissolve=None):
    """pos: body centre (world). facing: world (dx, dy) the robot's front (+Y local) points to."""
    acc = accent_mats(k)
    body_m, joint_m = M_ROBOT, M_JOINT
    if dissolve is not None:
        body_m = dissolve_mat(f"holo_body_{k}", "#EFEDE9", AG[k], dissolve)
        joint_m = dissolve_mat(f"holo_joint_{k}", "#2E3136", AG[k], dissolve)
        for key in ("soft", "visor"):
            acc[key] = dissolve_mat(f"holo_{key}_{k}", AG[k], AG[k], dissolve, emit=0.8)
    lean = pose.get("lean", 0.0)
    B = T(pos) @ Rz(look_dir(facing) + pose.get("yaw", 0.0)) @ Rx(lean) @ Ry(pose.get("roll", 0.0))
    ellipsoid(f"bot{k}_body", 0.29, 0.27, 0.33, B, body_m)
    torus(f"bot{k}_belt", 1.0, 0.024, B @ T((0, 0, -0.03)) @ S(0.287, 0.267, 1.0), acc["soft"], rseg=10)
    # chest light
    ellipsoid(f"bot{k}_chest", 0.045, 0.02, 0.045, B @ T((0, 0.262, 0.1)), acc["glow"] if dissolve is None else acc["soft"])
    cyl(f"bot{k}_neck", 0.075, 0.1, B @ T((0, 0, 0.36)), joint_m, seg=32)
    Hm = B @ T((0, 0, 0.6)) @ Rz(pose.get("head_yaw", 0.0)) @ Rx(pose.get("head_pitch", 0.0)) @ Ry(pose.get("head_roll", 0.0))
    hx, hy, hz = 0.285, 0.255, 0.225
    ellipsoid(f"bot{k}_head", hx, hy, hz, Hm, body_m)
    # visor: a band of a slightly larger ellipsoid wrapping the front and sides
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=96, v_segments=48, radius=1.0)
    kill = []
    for v in bm.verts:
        lat = math.degrees(math.asin(max(-1, min(1, v.co.z))))
        az = math.degrees(math.atan2(v.co.x, v.co.y))  # 0 = front (+Y)
        if not (-19 <= lat <= 21 and abs(az) <= 93):
            kill.append(v)
    bmesh.ops.delete(bm, geom=kill, context="VERTS")
    bmesh.ops.scale(bm, vec=Vector((hx * 1.03, hy * 1.03, hz * 1.03)), verts=bm.verts)
    vis = put(f"bot{k}_visor", bm_to_mesh(f"bot{k}_visor", bm), acc["visor"], Hm @ T((0, 0, 0.012)))
    sol = vis.modifiers.new("solid", "SOLIDIFY")
    sol.thickness = 0.014
    sol.offset = 1.0
    # eyes
    eye_mode = pose.get("eyes", "open")
    for s in (-1, 1):
        ex, ez = s * 0.095, 0.02
        ey = hy * 1.05 * math.sqrt(max(0.0, 1 - (ex / (hx * 1.05)) ** 2 - (ez / (hz * 1.05)) ** 2)) + 0.012
        EM = Hm @ T((ex, ey, ez + 0.012)) @ Rz(-s * math.asin(ex / hx) * 0.8)
        if eye_mode == "happy":
            arc_curve(f"bot{k}_eye{s}", 0.04, rad(20), rad(160), 0.011, EM @ T((0, 0, -0.018)), acc["eye"])
        else:
            ellipsoid(f"bot{k}_eye{s}", 0.03, 0.012, 0.045, EM, acc["eye"])
    # ears + antenna
    for s in (-1, 1):
        cyl(f"bot{k}_ear{s}", 0.092, 0.06, Hm @ T((s * (hx + 0.012), 0, 0.012)) @ Ry(rad(90)), joint_m, seg=32, bev=0.012)
        cyl(f"bot{k}_earcap{s}", 0.058, 0.02, Hm @ T((s * (hx + 0.05), 0, 0.012)) @ Ry(rad(90)), acc["glow"] if dissolve is None else acc["soft"], seg=32)
    cyl(f"bot{k}_ant", 0.012, 0.14, Hm @ T((0.0, -0.02, hz + 0.07)), joint_m, seg=12)
    ellipsoid(f"bot{k}_antball", 0.038, 0.038, 0.038, Hm @ T((0.0, -0.02, hz + 0.155)), acc["glow"] if dissolve is None else acc["soft"], us=24, vs=12)
    # arms: capsules from the shoulders towards a direction (robot-local) or a world target
    Binv = B.inverted()
    for side in ("L", "R"):
        s = -1 if side == "L" else 1
        sh = Vector((s * 0.285, 0.0, 0.1))
        tgt = pose.get(f"hand_{side}")
        if tgt is not None and pose.get("hand_world", False):
            d = (Binv @ Vector(tgt)) - sh
        elif tgt is not None:
            d = Vector(tgt) - sh
        else:
            d = Vector((s * 0.15, 0.1, -1.0))
        L = max(0.18, min(d.length, 0.46))
        d.normalize()
        rot = Vector((0, 0, 1)).rotation_difference(d).to_matrix().to_4x4()
        capsule(f"bot{k}_arm{side}", 0.055, L, B @ T(sh + d * (L / 2)) @ rot, body_m)
        ellipsoid(f"bot{k}_hand{side}", 0.068, 0.068, 0.068, B @ T(sh + d * (L + 0.01)), joint_m, us=24, vs=12)
        cyl(f"bot{k}_shoulder{side}", 0.06, 0.04, B @ T(sh + Vector((-s * 0.01, 0, 0))) @ Ry(rad(90)), joint_m, seg=24)
    return B, Hm

def dissolve_mat(name, base_hex, glow_hex, thr, emit=0.0):
    """Materialising: solid above world-z `thr`, a hologram below, a bright seam at the edge."""
    m = new_mat(name)
    nt = m.node_tree
    L = nt.links
    b = nt.nodes["Principled BSDF"]
    out = nt.nodes["Material Output"]
    b.inputs["Base Color"].default_value = lin(base_hex)
    b.inputs["Roughness"].default_value = 0.35
    b.inputs["Emission Color"].default_value = lin(glow_hex)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    L.new(geo.outputs["Position"], sep.inputs[0])
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 9.0
    L.new(geo.outputs["Position"], noise.inputs["Vector"])
    nm = nt.nodes.new("ShaderNodeMath"); nm.operation = "MULTIPLY_ADD"
    L.new(noise.outputs["Fac"], nm.inputs[0]); nm.inputs[1].default_value = 0.22; nm.inputs[2].default_value = -0.11
    zz = nt.nodes.new("ShaderNodeMath"); zz.operation = "ADD"
    L.new(sep.outputs["Z"], zz.inputs[0]); L.new(nm.outputs[0], zz.inputs[1])
    solid = nt.nodes.new("ShaderNodeMapRange")
    solid.inputs["From Min"].default_value = thr - 0.006
    solid.inputs["From Max"].default_value = thr + 0.006
    L.new(zz.outputs[0], solid.inputs["Value"])
    dist = nt.nodes.new("ShaderNodeMath"); dist.operation = "SUBTRACT"
    L.new(zz.outputs[0], dist.inputs[0]); dist.inputs[1].default_value = thr
    ab = nt.nodes.new("ShaderNodeMath"); ab.operation = "ABSOLUTE"
    L.new(dist.outputs[0], ab.inputs[0])
    edge = nt.nodes.new("ShaderNodeMapRange")
    edge.inputs["From Min"].default_value = 0.0
    edge.inputs["From Max"].default_value = 0.05
    edge.inputs["To Min"].default_value = 9.0
    edge.inputs["To Max"].default_value = emit
    L.new(ab.outputs[0], edge.inputs["Value"])
    L.new(edge.outputs[0], b.inputs["Emission Strength"])
    holo = nt.nodes.new("ShaderNodeEmission")
    holo.inputs["Color"].default_value = lin(glow_hex)
    holo.inputs["Strength"].default_value = 1.6
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    # hologram: faint scanlines below the seam
    wave = nt.nodes.new("ShaderNodeTexWave")
    wave.wave_type = "BANDS"; wave.bands_direction = "Z"
    wave.inputs["Scale"].default_value = 18.0
    wave.inputs["Distortion"].default_value = 0.0
    L.new(geo.outputs["Position"], wave.inputs["Vector"])
    wm = nt.nodes.new("ShaderNodeMapRange")
    wm.inputs["To Min"].default_value = 0.08
    wm.inputs["To Max"].default_value = 0.42
    L.new(wave.outputs["Fac"], wm.inputs["Value"])
    ghost = nt.nodes.new("ShaderNodeMixShader")
    L.new(wm.outputs[0], ghost.inputs[0]); L.new(tr.outputs[0], ghost.inputs[1]); L.new(holo.outputs[0], ghost.inputs[2])
    final = nt.nodes.new("ShaderNodeMixShader")
    L.new(solid.outputs[0], final.inputs[0]); L.new(ghost.outputs[0], final.inputs[1]); L.new(b.outputs[0], final.inputs[2])
    L.new(final.outputs[0], out.inputs["Surface"])
    m.surface_render_method = "BLENDED"
    m.use_backface_culling = False
    return m

def fade_mat(name, col, base_alpha, strength=2.2, facing=1.4):
    """Emissive, fades out from bottom (generated z=0) to top; brighter at grazing angles."""
    m = new_mat(name)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Generated"], sep.inputs[0])
    ramp = nt.nodes.new("ShaderNodeMapRange")
    ramp.inputs["From Min"].default_value = 0.0
    ramp.inputs["From Max"].default_value = 1.0
    ramp.inputs["To Min"].default_value = base_alpha
    ramp.inputs["To Max"].default_value = 0.0
    ramp.interpolation_type = "SMOOTHSTEP"
    nt.links.new(sep.outputs["Z"], ramp.inputs["Value"])
    lw = nt.nodes.new("ShaderNodeLayerWeight")
    lw.inputs["Blend"].default_value = 0.35
    fm = nt.nodes.new("ShaderNodeMath"); fm.operation = "MULTIPLY"
    nt.links.new(ramp.outputs[0], fm.inputs[0]); nt.links.new(lw.outputs["Facing"], fm.inputs[1])
    fm2 = nt.nodes.new("ShaderNodeMath"); fm2.operation = "MULTIPLY_ADD"
    nt.links.new(fm.outputs[0], fm2.inputs[0]); fm2.inputs[1].default_value = facing
    nt.links.new(ramp.outputs[0], fm2.inputs[2])
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = lin(col)
    em.inputs["Strength"].default_value = strength
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(fm2.outputs[0], mix.inputs[0]); nt.links.new(tr.outputs[0], mix.inputs[1]); nt.links.new(em.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs["Surface"])
    m.surface_render_method = "BLENDED"
    m.use_backface_culling = False
    return m

def hover_field(name, x, y, k, top):
    m = fade_mat(f"hover_{k}", AG[k], 0.22, strength=1.8, facing=1.0)
    bm = bmesh.new()
    h = top - 0.05
    bmesh.ops.create_cone(bm, cap_ends=False, cap_tris=False, segments=48, radius1=0.33, radius2=0.2, depth=h)
    put(name, bm_to_mesh(name, bm), m, T((x, y, 0.05 + h / 2)))
    cyl(f"{name}_disc", 0.3, 0.004, T((x, y, 0.043)), fade_disc_mat(f"hoverdisc_{k}", AG[k]), seg=48)

def fade_disc_mat(name, col):
    m = new_mat(name)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    grad = nt.nodes.new("ShaderNodeTexGradient"); grad.gradient_type = "SPHERICAL"
    mp = nt.nodes.new("ShaderNodeMapping"); mp.inputs["Location"].default_value = (0.0, 0.0, 0.0)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    mp.inputs["Scale"].default_value = (3.3, 3.3, 3.3)
    nt.links.new(mp.outputs["Vector"], grad.inputs["Vector"])
    em = nt.nodes.new("ShaderNodeEmission"); em.inputs["Color"].default_value = lin(col); em.inputs["Strength"].default_value = 2.5
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(grad.outputs["Fac"], mix.inputs[0]); nt.links.new(tr.outputs[0], mix.inputs[1]); nt.links.new(em.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs["Surface"])
    m.surface_render_method = "BLENDED"
    return m

def beam(name, x, y, k, height=2.4):
    m = fade_mat(f"beam_{k}", AG[k], 0.34)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=False, cap_tris=False, segments=64, radius1=0.42, radius2=0.36, depth=height)
    put(name, bm_to_mesh(name, bm), m, T((x, y, 0.05 + height / 2)))
    # spawn rings on the floor
    ring = emit_mat(f"spawnring_{k}", AG[k], 5.0)
    torus(f"{name}_r1", 0.52, 0.012, T((x, y, 0.03)), ring, rseg=8)
    torus(f"{name}_r2", 0.66, 0.008, T((x, y, 0.03)), emit_mat(f"spawnring2_{k}", AG[k], 2.5), rseg=8, arc=rad(250))
    # materialising voxels
    import random
    rnd = random.Random(7)
    vox = emit_mat(f"vox_{k}", mix_hex(AG[k], "#FFFFFF", 0.35), 5.0)
    for i in range(16):
        a = rnd.uniform(0, 2 * math.pi)
        r = rnd.uniform(0.12, 0.4)
        z = rnd.uniform(0.2, 1.1)
        sz = rnd.uniform(0.018, 0.04)
        rbox(f"{name}_vox{i}", (sz, sz, sz), T((x + r * math.cos(a), y + r * math.sin(a), z)) @ Rz(a) @ Rx(a * 2), vox, bev=0)

# ---------------------------------------------------------------- build the six workstations
screens = {}
stations = {
    "A": ("R", 0), "B": ("R", 1), "E": ("R", 2),
    "C": ("V", 0), "D": ("V", 1), "F": ("V", 2),
}
for k, (row, i) in stations.items():
    x, y = DESK_X[i], ROW_Y[row]
    desk(f"desk{k}", x, y)
    mx, my = x + 0.18, y + 0.2
    screens[k] = monitor(f"mon{k}", mx, my, os.path.join(TEX, f"screen_{k}.png"), k)
    keyboard(f"kb{k}", x - 0.12, y - 0.24, rot=rad(8))
    px, py = x - 0.5, y - 1.0
    pad(f"pad{k}", px, py, k, lit=(k != "F"))
    # coloured spill from each lit screen onto the desk and the robot
    if k != "F":
        Ms, sw, sh = screens[k]
        ld = bpy.data.lights.new(f"spill{k}", "AREA")
        ld.shape = "RECTANGLE"; ld.size = sw * 0.9; ld.size_y = sh * 0.9
        ld.color = lin(AG[k])[:3]
        ld.energy = 30.0 if k != "D" else 18.0
        ld.use_shadow = False
        lo = bpy.data.objects.new(f"spill{k}", ld)
        coll.objects.link(lo)
        lo.matrix_world = Ms @ T((0, -0.06, 0)) @ Rx(rad(-90))

# props
mug("mugA", -3.0 + 0.72, ROW_Y["R"] - 0.22, M_MUG)
mug("mugE", 3.0 - 0.72, ROW_Y["R"] - 0.12, mat("mugE", "#D97757", 0.45))
for j, bm_ in enumerate((M_BOOK1, M_BOOK3, M_BOOK2)):
    rbox(f"bookB{j}", (0.34, 0.24, 0.035), T((0.0 + 0.72, ROW_Y["R"] - 0.2, DESK_H + 0.018 + j * 0.037)) @ Rz(rad(-8 + j * 7)), bm_, bev=0.006)
rbox("noteC", (0.26, 0.18, 0.006), T((-3.0 + 0.72, ROW_Y["V"] - 0.2, DESK_H + 0.003)) @ Rz(rad(-12)), mat("paper", "#F2EFE9", 0.8), bev=0.002)
# back corner, far enough behind desk A that its pot shows standing on the floor (at -4.6, 2.7 the pot rim
# lined up with the desk corner and read as a plate on the desk)
plant("plant_back", -4.85, 3.0, 1.0, tall=True)
plant("plant_front", 4.65, -4.1, 0.85, pot=M_POT2)
plant("plant_right", 4.65, 2.75, 0.75)

# ---------------------------------------------------------------- robots
def world_hand(k, dx, dy, dz):
    x, y = DESK_X[stations[k][1]], ROW_Y[stations[k][0]]
    return (x + dx, y + dy, dz)

def station_xy(k):
    return DESK_X[stations[k][1]], ROW_Y[stations[k][0]]

xa, ya = station_xy("A")
monA = Vector((xa + 0.18, ya + 0.2))
posA = Vector((xa - 0.5, ya - 1.0, 0.82))
hover_field("hoverA", posA.x, posA.y, "A", posA.z - 0.33)
faceA = (monA.x - posA.x, monA.y - posA.y)
robot("A", posA, faceA, {
    "lean": rad(-6), "head_pitch": rad(-6),
    "hand_world": True,
    "hand_L": world_hand("A", -0.36, -0.28, DESK_H + 0.04),
    "hand_R": world_hand("A", -0.02, -0.26, DESK_H + 0.04),
})

xb, yb = station_xy("B")
posB = Vector((xb - 0.5, yb - 1.0, 0.82))
hover_field("hoverB", posB.x, posB.y, "B", posB.z - 0.33)
faceB = (xb + 0.18 - posB.x, yb + 0.2 - posB.y)
_, HB = robot("B", posB, faceB, {
    "head_roll": rad(-10), "head_pitch": rad(4), "lean": rad(4),
    "hand_R": (0.3, 0.46, 0.32), "hand_L": (-0.3, 0.1, -0.36),
})
# magnifying glass in B's right hand
BB = T(posB) @ Rz(look_dir(faceB)) @ Rx(rad(4))
_d = Vector((0.3, 0.46, 0.32)) - Vector((0.285, 0, 0.1))
hand = BB @ (Vector((0.285, 0.0, 0.1)) + _d.normalized() * (min(_d.length, 0.46) + 0.01))
HR = T(hand) @ Rz(look_dir(faceB)) @ Rz(rad(-35))
cyl("magB_handle", 0.02, 0.16, HR @ T((0, 0.0, 0.06)), M_DARKMETAL, seg=16)
lensM = HR @ T((0.0, 0.0, 0.26)) @ Rx(rad(90))
torus("magB_rim", 0.13, 0.018, lensM, M_DARKMETAL, seg=48, rseg=10)
cyl("magB_glass", 0.125, 0.006, lensM, mat("glass", "#9FC3E6", 0.05, emit="#6A9BCC", estr=0.6), seg=48)

xc, yc = station_xy("C")
posC = Vector((xc - 0.5, yc - 1.0, 0.82))
hover_field("hoverC", posC.x, posC.y, "C", posC.z - 0.33)
faceC = (xc + 0.18 - posC.x, yc + 0.2 - posC.y)
robot("C", posC, faceC, {
    "lean": rad(8), "head_pitch": rad(6), "head_roll": rad(8),
    "hand_L": (-0.33, 0.12, -0.36), "hand_R": (0.08, 0.3, 0.4),
})

xd, yd = station_xy("D")
posD = Vector((xd - 0.5, yd - 1.0, 0.98))
beam("beamD", posD.x, posD.y, "D")
robot("D", posD, (0.7, -0.7), {"hand_L": (-0.42, 0.05, -0.35), "hand_R": (0.42, 0.05, -0.35), "head_pitch": rad(-4)}, dissolve=1.02)

xe, ye = station_xy("E")
posE = Vector((xe - 0.5, ye - 1.0, 0.86))
hover_field("hoverE", posE.x, posE.y, "E", posE.z - 0.33)
robot("E", posE, (0.75, -0.66), {
    "lean": rad(12), "eyes": "happy", "head_roll": rad(6),
    "hand_L": (-0.46, -0.05, 0.62), "hand_R": (0.46, -0.05, 0.62),
})

# ---------------------------------------------------------------- lights, world, render
world = bpy.data.worlds.new("world") if scene.world is None else scene.world
scene.world = world
if world.node_tree is None:
    world.use_nodes = True
bg = world.node_tree.nodes.get("Background")
bg.inputs["Color"].default_value = lin("#5A6474")
bg.inputs["Strength"].default_value = 0.85

def sun(name, direction, color, strength, angle, shadow=True):
    ld = bpy.data.lights.new(name, "SUN")
    ld.energy = strength
    ld.color = lin(color)[:3]
    ld.angle = rad(angle)
    ld.use_shadow = shadow
    ob = bpy.data.objects.new(name, ld)
    coll.objects.link(ob)
    ob.rotation_euler = Vector(direction).normalized().to_track_quat("-Z", "Y").to_euler()
    return ob

sun("key", (0.55, 0.9, -1.25), "#FFEBD8", 4.2, 5.0)
sun("fill", (-0.8, -0.2, -0.6), "#B9CCFF", 0.55, 20.0, shadow=False)
sun("rim", (-0.3, -0.9, -0.5), "#FFD3B0", 0.9, 10.0, shadow=False)

scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x, scene.render.resolution_y = W, H
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
ee = scene.eevee
ee.taa_render_samples = 96
ee.use_raytracing = True
ee.ray_tracing_method = "SCREEN"
ee.use_fast_gi = True
ee.fast_gi_method = "GLOBAL_ILLUMINATION"
ee.fast_gi_distance = 1.2
ee.use_shadows = True
ee.shadow_ray_count = 3
ee.shadow_step_count = 8
for vt in ("Khronos PBR Neutral", "AgX", "Standard"):
    try:
        scene.view_settings.view_transform = vt
        break
    except TypeError:
        continue
scene.view_settings.look = "None"
scene.view_settings.exposure = 0.0
print("view transform:", scene.view_settings.view_transform)

tree = bpy.data.node_groups.new("comp", "CompositorNodeTree")
tree.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
rl = tree.nodes.new("CompositorNodeRLayers")
gl = tree.nodes.new("CompositorNodeGlare")
for v in ("Bloom", "BLOOM"):
    try:
        gl.inputs["Type"].default_value = v
        break
    except Exception as e:
        print("glare type", v, e)
gl.inputs["Threshold"].default_value = 0.85
gl.inputs["Strength"].default_value = 0.55
gl.inputs["Size"].default_value = 0.6
go = tree.nodes.new("NodeGroupOutput")
tree.links.new(rl.outputs["Image"], gl.inputs["Image"])
tree.links.new(gl.outputs["Image"], go.inputs[0])
scene.compositing_node_group = tree
scene.render.use_compositing = True

cam_d = bpy.data.cameras.new("cam")
cam_d.type = "ORTHO"
cam = bpy.data.objects.new("cam", cam_d)
coll.objects.link(cam)
scene.camera = cam
cam_d.clip_start = 0.1
cam_d.clip_end = 200

def project(p):
    v = world_to_camera_view(scene, cam, Vector(p))
    return [round(v.x * W, 1), round((1 - v.y) * H, 1)]

def render(path):
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)

out = {}
if ONLY in ("both", "overview"):
    rot = (rad(60), 0.0, rad(45))
    cam.rotation_euler = rot
    target = Vector((0.35, -0.95, 0.55))
    back = cam.rotation_euler.to_matrix() @ Vector((0, 0, 1))
    cam.location = target + back * 40
    # fit the studio into the frame below the overlay header: project the extremes into camera space
    R3 = cam.rotation_euler.to_matrix()
    rx_, ry_ = R3 @ Vector((1, 0, 0)), R3 @ Vector((0, 1, 0))
    hw, hd = SLAB_W / 2, SLAB_D / 2
    pts = [SLAB_C + Vector((sx * hw, sy * hd, z)) for sx in (-1, 1) for sy in (-1, 1) for z in (0.0, -0.42)]
    pts += [Vector((-4.6, 2.7, 2.1)), Vector((3.18, 2.25, 1.75)), Vector((DESK_X[0] - 0.5, ROW_Y["R"] - 1.0, 2.35))]
    xs = [p.dot(rx_) for p in pts]; ys = [p.dot(ry_) for p in pts]
    # the diamond's corners are rounded off, so allow the bounding box to shrink by the corner radius
    FIT = (60, 150, 1540, 975)  # target pixel box: left, top, right, bottom
    span_x = (max(xs) - min(xs)) - 0.9
    span_y = (max(ys) - min(ys)) - 0.4
    scale = max(span_x / ((FIT[2] - FIT[0]) / W), span_y / ((FIT[3] - FIT[1]) / W))
    cam_d.ortho_scale = scale
    upp = scale / W  # world units per pixel
    cx = (max(xs) + min(xs)) / 2 - ((FIT[0] + FIT[2]) / 2 - W / 2) * upp
    cy = (max(ys) + min(ys)) / 2 + ((FIT[1] + FIT[3]) / 2 - H / 2) * upp
    cam.location = rx_ * cx + ry_ * cy + back * 40
    cam_d.shift_y = 0.0
    print("ortho", round(scale, 2))
    bpy.context.view_layer.update()
    ov = {}
    for k in "ABCDEF":
        x, y = station_xy(k)
        top = 2.3 if k != "D" else 2.55
        ov[k] = {
            "head": project((x - 0.5, y - 1.0, 1.85 if k != "D" else 1.95)),
            "tag": project((x - 0.5, y - 1.0, top)),
            "screen": project(screens[k][0] @ Vector((0, 0, 0))),
            "desk": project((x, y, DESK_H)),
        }
        Ms, sw, sh = screens[k]
        ov[k]["screenQuad"] = [project(Ms @ Vector(c)) for c in ((-sw/2, 0, sh/2), (sw/2, 0, sh/2), (sw/2, 0, -sh/2), (-sw/2, 0, -sh/2))]
    ov["podR"] = project((-4.45, ROW_Y["R"] - 1.72, 0.02))
    ov["podV"] = project((-4.45, ROW_Y["V"] - 1.72, 0.02))
    out["overview"] = ov
    render(os.path.join(BUILD, "base_overview.png"))

if ONLY in ("both", "closeup"):
    # focus mode: only station A (desk, monitor, keyboard, pad, robot, its props) and the floor under it stay rendered
    keep = ("deskA", "monA", "kbA", "padA", "botA", "hoverA", "mugA", "spillA", "slab", "rug_R", "rugedge_R", "scr_")
    for ob in scene.objects:
        if ob.type in ("LIGHT", "CAMERA"):
            continue
        ob.hide_render = not ob.name.startswith(keep)
    Ms, sw, sh = screens["A"]
    c = Ms @ Vector((0, 0, 0))
    n = (Ms.to_3x3() @ Vector((0, -1, 0))).normalized()
    yaw = look_dir((-n.x, -n.y)) + rad(CU_YAW)
    cam.rotation_euler = (rad(90 - CU_DOWN), 0.0, yaw)
    R3 = cam.rotation_euler.to_matrix()
    back, right, up = R3 @ Vector((0, 0, 1)), R3 @ Vector((1, 0, 0)), R3 @ Vector((0, 1, 0))
    cam_d.ortho_scale = CU_SCALE
    cam_d.shift_x = cam_d.shift_y = 0.0
    upp = CU_SCALE / W
    # put the screen centre at pixel CU_AT
    cam.location = c + back * 30 - right * ((CU_AT[0] - W / 2) * upp) + up * ((CU_AT[1] - H / 2) * upp)
    bpy.context.view_layer.update()
    out["closeup"] = {
        "screenQuad": [project(Ms @ Vector(p)) for p in ((-sw/2, 0, sh/2), (sw/2, 0, sh/2), (sw/2, 0, -sh/2), (-sw/2, 0, -sh/2))],
        "head": project(posA + Vector((0, 0, 0.9))),
    }
    render(os.path.join(BUILD, "base_closeup.png"))
    for ob in scene.objects:
        ob.hide_render = False

prev = {}
ap = os.path.join(BUILD, "anchors.json")
if os.path.exists(ap):
    prev = json.load(open(ap))
prev.update(out)
json.dump(prev, open(ap, "w"), indent=1)
print("done", list(out))
