# "Command deck" - a circular mission-control room for MuxCode's Agents tab (design sample, not product code).
#
#   node render.mjs              # all three steps below
#   node render.mjs screens      # monitor textures -> build/tex/*.png
#   "/Applications/Blender.app/Contents/MacOS/Blender" --background --factory-startup --python scene.py
#   node render.mjs compose      # HUD overlay -> overview.png, closeup.png
#
# All paths are under designs/exports/agents-view/control-room/ (gitignored): reads build/tex/*.png, writes
# build/render_overview.png, build/render_closeup.png and build/anchors.json.
#
# Everything is built at computed WORLD coordinates (object.matrix_world = station frame @ local offset);
# nothing is parented, so nothing can be double-offset.
import bpy, bmesh, math, os, json
from mathutils import Vector, Matrix
from bpy_extras.object_utils import world_to_camera_view

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", "..", ".."))
OUT = os.path.join(ROOT, "designs", "exports", "agents-view", os.path.basename(HERE))
BUILD = os.path.join(OUT, "build")
os.makedirs(BUILD, exist_ok=True)
FONTS = os.path.join(ROOT, "node_modules", "@expo-google-fonts")
F_SANS = os.path.join(FONTS, "geist", "600SemiBold", "Geist_600SemiBold.ttf")
F_MONO = os.path.join(FONTS, "geist-mono", "500Medium", "GeistMono_500Medium.ttf")
TEX = os.path.join(BUILD, "tex")
ONLY = os.environ.get("CR_ONLY", "")          # "overview" / "closeup" to render one camera
SAMPLES = int(os.environ.get("CR_SAMPLES", "64"))

W, H = 1600, 1000

# ---------------------------------------------------------------- palette (DESIGN.md §2)
def srgb(h):
    h = h.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c) + (1.0,)

BG, SURFACE, SURF2, SURF3, TERM = "#16181C", "#202226", "#26282D", "#2B2E33", "#101216"
PRIMARY, SUCCESS, ERROR, WARNING = "#D97757", "#4E9F72", "#D65C5C", "#C99A45"
TEXT2, TEXT3 = "#AFB1B6", "#95989E"

# ---------------------------------------------------------------- the story
# angle is measured from +X; the camera sits on -Y, so larger angles are further left in frame.
STATIONS = [
    dict(key="E", ang=160, col="#E07A9E", state="done",     phase="Review", screen="E.png"),
    dict(key="A", ang=136, col="#6A9BCC", state="typing",   phase="Review", screen="A.png"),
    dict(key="B", ang=112, col="#C58AF9", state="review",   phase="Review", screen="B.png"),
    dict(key="C", ang=68,  col="#E3B341", state="tests",    phase="Verify", screen="C.png"),
    dict(key="D", ang=44,  col="#4FB3BF", state="spawning", phase="Verify", screen="D.png"),
    dict(key="F", ang=20,  col="#7B7E84", state="empty",    phase="Verify", screen=None),
]
R_CHAIR = 3.95      # chair centre radius; the station's local origin
R_WALL = 7.4

# ---------------------------------------------------------------- reset
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
scene = bpy.context.scene
col_main = scene.collection

# ---------------------------------------------------------------- materials
_mats = {}
def principled(name, color, rough=0.5, metal=0.0, spec=0.5, emit=None, estr=0.0, coat=0.0):
    if name in _mats: return _mats[name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = srgb(color) if isinstance(color, str) else color
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Specular IOR Level"].default_value = spec
    if coat: b.inputs["Coat Weight"].default_value = coat; b.inputs["Coat Roughness"].default_value = 0.08
    if emit:
        b.inputs["Emission Color"].default_value = srgb(emit)
        b.inputs["Emission Strength"].default_value = estr
    _mats[name] = m
    return m

def emissive(name, color, strength):
    if name in _mats: return _mats[name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; nt.nodes.clear()
    e = nt.nodes.new("ShaderNodeEmission"); e.inputs[0].default_value = srgb(color); e.inputs[1].default_value = strength
    o = nt.nodes.new("ShaderNodeOutputMaterial")
    nt.links.new(e.outputs[0], o.inputs[0])
    _mats[name] = m
    return m

def holo(name, color, strength, fade=None, stripes=0.0, facing=0.0, dash=None):
    """Additive light: Transparent + Emission * mask.
    fade=(z0, z1): mask falls from 1 at world z0 to 0 at world z1.
    stripes: horizontal scanline frequency (per metre of world z).
    facing: 0..1, how much the silhouette edges brighten (Layer Weight facing).
    dash=(freq): dashes along the object's local X (for flat strips)."""
    if name in _mats: return _mats[name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    m.surface_render_method = "BLENDED"
    m.use_transparency_overlap = True
    nt = m.node_tree; nt.nodes.clear(); L = nt.links.new
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    add = nt.nodes.new("ShaderNodeAddShader")
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    em = nt.nodes.new("ShaderNodeEmission"); em.inputs[0].default_value = srgb(color)
    L(tr.outputs[0], add.inputs[0]); L(em.outputs[0], add.inputs[1]); L(add.outputs[0], out.inputs[0])
    mask = None
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ"); L(tc.outputs["Object"], sep.inputs[0])
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    wsep = nt.nodes.new("ShaderNodeSeparateXYZ"); L(geo.outputs["Position"], wsep.inputs[0])
    def mul(a, b):
        n = nt.nodes.new("ShaderNodeMath"); n.operation = "MULTIPLY"
        if isinstance(a, float): n.inputs[0].default_value = a
        else: L(a, n.inputs[0])
        if isinstance(b, float): n.inputs[1].default_value = b
        else: L(b, n.inputs[1])
        return n.outputs[0]
    if fade:
        mr = nt.nodes.new("ShaderNodeMapRange"); mr.inputs["From Min"].default_value = fade[0]; mr.inputs["From Max"].default_value = fade[1]
        mr.inputs["To Min"].default_value = 1.0; mr.inputs["To Max"].default_value = 0.0
        L(wsep.outputs["Z"], mr.inputs["Value"])
        pw = nt.nodes.new("ShaderNodeMath"); pw.operation = "POWER"; L(mr.outputs[0], pw.inputs[0]); pw.inputs[1].default_value = 1.6
        mask = pw.outputs[0]
    if stripes:
        s1 = mul(wsep.outputs["Z"], stripes * 2 * math.pi)
        sn = nt.nodes.new("ShaderNodeMath"); sn.operation = "SINE"; L(s1, sn.inputs[0])
        mr2 = nt.nodes.new("ShaderNodeMapRange"); mr2.inputs["From Min"].default_value = -1; mr2.inputs["From Max"].default_value = 1
        mr2.inputs["To Min"].default_value = 0.25; mr2.inputs["To Max"].default_value = 1.0
        L(sn.outputs[0], mr2.inputs["Value"])
        mask = mr2.outputs[0] if mask is None else mul(mask, mr2.outputs[0])
    if dash:
        s1 = mul(sep.outputs["X"], dash * 2 * math.pi)
        sn = nt.nodes.new("ShaderNodeMath"); sn.operation = "SINE"; L(s1, sn.inputs[0])
        gt = nt.nodes.new("ShaderNodeMath"); gt.operation = "GREATER_THAN"; L(sn.outputs[0], gt.inputs[0]); gt.inputs[1].default_value = 0.0
        mask = gt.outputs[0] if mask is None else mul(mask, gt.outputs[0])
    if facing:
        lw = nt.nodes.new("ShaderNodeLayerWeight"); lw.inputs[0].default_value = 0.35
        mr3 = nt.nodes.new("ShaderNodeMapRange"); mr3.inputs["To Min"].default_value = 1 - facing; mr3.inputs["To Max"].default_value = 1.0 + facing * 2
        L(lw.outputs["Facing"], mr3.inputs["Value"])
        mask = mr3.outputs[0] if mask is None else mul(mask, mr3.outputs[0])
    if mask is None:
        em.inputs[1].default_value = strength
    else:
        L(mul(mask, float(strength)), em.inputs[1])
    _mats[name] = m
    return m

def screen_mat(name, img_file, strength=1.0):
    if name in _mats: return _mats[name]
    m = bpy.data.materials.new(name); m.use_nodes = True
    nt = m.node_tree; b = nt.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = srgb("#050607")
    b.inputs["Roughness"].default_value = 0.32
    b.inputs["Specular IOR Level"].default_value = 0.12
    if img_file:
        img = bpy.data.images.load(os.path.join(TEX, img_file))
        t = nt.nodes.new("ShaderNodeTexImage"); t.image = img; t.interpolation = "Cubic"
        nt.links.new(t.outputs["Color"], b.inputs["Emission Color"])
        b.inputs["Emission Strength"].default_value = strength
    _mats[name] = m
    return m

# ---------------------------------------------------------------- mesh helpers
def new_obj(name, bm, mat, smooth=False, mw=None):
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    if smooth:
        for p in me.polygons: p.use_smooth = True
    ob = bpy.data.objects.new(name, me); col_main.objects.link(ob)
    if mat: ob.data.materials.append(mat)
    if mw is not None: ob.matrix_world = mw
    return ob

def bevel(ob, w=0.01, seg=3):
    md = ob.modifiers.new("bev", "BEVEL"); md.width = w; md.segments = seg; md.limit_method = "ANGLE"
    md.harden_normals = False
    return ob

def box(name, size, mat, mw, bev=0.0):
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts: v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    ob = new_obj(name, bm, mat, mw=mw)
    if bev: bevel(ob, bev)
    return ob

def sphere(name, center, radius, mat, scale=(1, 1, 1), seg=32, mw=None):
    bm = bmesh.new(); bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=1.0)
    for v in bm.verts: v.co = Vector((v.co.x * radius * scale[0], v.co.y * radius * scale[1], v.co.z * radius * scale[2]))
    m = mw if mw is not None else Matrix.Translation(center)
    return new_obj(name, bm, mat, smooth=True, mw=m)

def basis(xdir, zdir):
    z = Vector(zdir).normalized(); x = Vector(xdir); x = (x - z * x.dot(z)).normalized(); y = z.cross(x)
    return Matrix(((x.x, y.x, z.x, 0), (x.y, y.y, z.y, 0), (x.z, y.z, z.z, 0), (0, 0, 0, 1)))

def rot_z_to(d):
    d = d.normalized()
    return Vector((0, 0, 1)).rotation_difference(d).to_matrix().to_4x4()

def cyl(name, a, b, r1, mat, r2=None, seg=24, caps=True):
    a, b = Vector(a), Vector(b)
    d = b - a; L = d.length
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=seg, radius1=r1, radius2=(r1 if r2 is None else r2), depth=L)
    return new_obj(name, bm, mat, smooth=True, mw=Matrix.Translation((a + b) / 2) @ rot_z_to(d))

def limb(name, a, b, r1, r2, mat):
    cyl(name, a, b, r1, mat, r2=r2, seg=20, caps=False)
    sphere(name + "_j0", a, r1, mat, seg=20)
    sphere(name + "_j1", b, r2, mat, seg=20)

def torus(name, center, R, r, mat, mw=None, arc=None, seg=96, rseg=12):
    """Torus in the local XY plane. arc=(a0,a1) degrees for a partial ring."""
    bm = bmesh.new()
    a0, a1 = (0, 360) if arc is None else arc
    closed = arc is None
    n = seg if closed else max(8, int(seg * (a1 - a0) / 360))
    rings = []
    for i in range(n if closed else n + 1):
        t = math.radians(a0 + (a1 - a0) * i / n)
        c = Vector((math.cos(t) * R, math.sin(t) * R, 0))
        out = Vector((math.cos(t), math.sin(t), 0))
        ring = []
        for j in range(rseg):
            p = 2 * math.pi * j / rseg
            ring.append(bm.verts.new(c + out * (r * math.cos(p)) + Vector((0, 0, r * math.sin(p)))))
        rings.append(ring)
    for i in range(len(rings) - (0 if closed else 1)):
        r0, r1_ = rings[i], rings[(i + 1) % len(rings)]
        for j in range(rseg):
            bm.faces.new((r0[j], r0[(j + 1) % rseg], r1_[(j + 1) % rseg], r1_[j]))
    m = mw if mw is not None else Matrix.Translation(center)
    return new_obj(name, bm, mat, smooth=True, mw=m)

def disc(name, center, R, mat, r_in=0.0, seg=128, mw=None):
    bm = bmesh.new()
    outer = [bm.verts.new((math.cos(2 * math.pi * i / seg) * R, math.sin(2 * math.pi * i / seg) * R, 0)) for i in range(seg)]
    if r_in <= 0:
        bm.faces.new(outer)
    else:
        inner = [bm.verts.new((math.cos(2 * math.pi * i / seg) * r_in, math.sin(2 * math.pi * i / seg) * r_in, 0)) for i in range(seg)]
        for i in range(seg):
            j = (i + 1) % seg
            bm.faces.new((inner[i], inner[j], outer[j], outer[i]))
    m = mw if mw is not None else Matrix.Translation(center)
    return new_obj(name, bm, mat, mw=m)

def revolve(name, profile, a0, a1, mat, seg=None, caps=True, smooth=False):
    """Sweep a (r, z) profile around the Z axis between angles a0..a1 (degrees), world coordinates."""
    seg = seg or max(8, int(abs(a1 - a0) * 1.2))
    bm = bmesh.new(); rings = []
    for i in range(seg + 1):
        t = math.radians(a0 + (a1 - a0) * i / seg)
        rings.append([bm.verts.new((r * math.cos(t), r * math.sin(t), z)) for (r, z) in profile])
    n = len(profile)
    for i in range(seg):
        for j in range(n - 1):
            bm.faces.new((rings[i][j], rings[i][j + 1], rings[i + 1][j + 1], rings[i + 1][j]))
    if caps:
        bm.faces.new(rings[0][::-1]); bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return new_obj(name, bm, mat, smooth=smooth)

def strip(name, a, b, width, mat, z=0.004):
    """A flat strip on the floor from a to b (xy), local X runs along the strip (for dash masks)."""
    a, b = Vector((a[0], a[1], z)), Vector((b[0], b[1], z))
    d = b - a; L = d.length
    bm = bmesh.new()
    vs = [bm.verts.new(v) for v in ((0, -width / 2, 0), (L, -width / 2, 0), (L, width / 2, 0), (0, width / 2, 0))]
    bm.faces.new(vs)
    ang = math.atan2(d.y, d.x)
    return new_obj(name, bm, mat, mw=Matrix.Translation(a) @ Matrix.Rotation(ang, 4, "Z"))

def text3d(name, body, font, size, mat, loc, face_to, align="CENTER", spacing=1.0):
    cu = bpy.data.curves.new(name, type="FONT"); cu.body = body; cu.font = font; cu.size = size
    cu.align_x = align; cu.align_y = "CENTER"; cu.space_character = spacing
    ob = bpy.data.objects.new(name, cu); col_main.objects.link(ob); ob.data.materials.append(mat)
    d = (Vector(face_to) - Vector(loc)); phi = math.atan2(d.x, -d.y)
    elev = math.atan2(d.z, math.hypot(d.x, d.y))
    # text reads along local X facing +Z; stand it up (normal -> -Y), lean it back toward the camera, then turn it
    ob.matrix_world = Matrix.Translation(loc) @ Matrix.Rotation(phi, 4, "Z") @ Matrix.Rotation(math.radians(90) - elev, 4, "X")
    return ob

# ---------------------------------------------------------------- station frame
def frame(ang_deg, r=R_CHAIR):
    t = math.radians(ang_deg)
    u = Vector((math.cos(t), math.sin(t), 0))        # forward: outward, toward the monitor
    right = Vector((math.sin(t), -math.cos(t), 0))
    o = u * r
    return Matrix(((right.x, u.x, 0, o.x), (right.y, u.y, 0, o.y), (0, 0, 1, 0), (0, 0, 0, 1)))

def P(M, x, y, z):
    return (M @ Vector((x, y, z, 1))).to_3d()

# ================================================================= ROOM
M_FLOOR = principled("floor", "#15171B", rough=0.32, spec=0.5)
M_FLOOR2 = principled("floor_inlay", "#1B1D22", rough=0.4)
M_SEAM = principled("seam", "#0C0D10", rough=0.8)
M_WALL = principled("wall", "#1C1E23", rough=0.62)
M_WALL_D = principled("wall_dark", "#131519", rough=0.7)
M_METAL = principled("metal", "#2A2D33", rough=0.38, metal=0.6)
M_CONSOLE = principled("console", "#202328", rough=0.45, coat=0.2)
M_DESKTOP = principled("desktop", "#2A2D33", rough=0.28, spec=0.6)
M_CHAIR = principled("chair", "#24272C", rough=0.6)
M_CHAIR_SEAT = principled("chair_seat", "#2E3137", rough=0.75)
M_BEZEL = principled("bezel", "#16181B", rough=0.35, metal=0.3)
M_SKIN = principled("agent", "#C9C5BE", rough=0.55, spec=0.35)
M_SKIN_DARK = principled("agent_dark", "#3A3D43", rough=0.4)
M_KEYS = principled("keys", "#1E2024", rough=0.5, emit="#3A4250", estr=0.4)

# floor: main disc + concentric seams + radial seams
disc("floor", (0, 0, 0), R_WALL + 0.05, M_FLOOR)
for r in (1.87, 3.3, 5.75, 6.6):
    disc(f"seam_r{r}", (0, 0, 0.0015), r + 0.008, M_SEAM, r_in=r - 0.008, seg=180)
for k in range(24):
    t = math.radians(k * 15 + 7.5)
    a = Vector((math.cos(t), math.sin(t))) * 1.87; b = Vector((math.cos(t), math.sin(t))) * R_WALL
    strip(f"seam_a{k}", a, b, 0.014, M_SEAM, z=0.0015)
# walkway ring behind the consoles, slightly lighter
disc("walkway", (0, 0, 0.001), 6.6, M_FLOOR2, r_in=5.75, seg=180)

# central dais
revolve("dais", [(0.0, 0.12), (1.72, 0.12), (1.76, 0.10), (1.78, 0.0)], 0, 360, M_CONSOLE, seg=160, caps=False, smooth=True)
torus("dais_glow", (0, 0, 0.004), 1.82, 0.006, emissive("dais_glow", PRIMARY, 2.2), seg=200, rseg=6)

# wall: panels with seams, a dado band and a light cove
WA0, WA1 = -32, 212     # the wall is a cutaway: the near side (behind the camera) is left open
revolve("wall", [(R_WALL, 0.0), (R_WALL, 5.4)], WA0, WA1, M_WALL, seg=160, caps=False, smooth=True)
revolve("wall_base", [(R_WALL - 0.06, 0.0), (R_WALL - 0.06, 0.28), (R_WALL, 0.28)], WA0, WA1, M_WALL_D, seg=160, caps=False, smooth=True)
revolve("wall_band", [(R_WALL - 0.04, 1.05), (R_WALL - 0.07, 1.07), (R_WALL - 0.07, 1.18), (R_WALL - 0.04, 1.2)], WA0, WA1, M_METAL, seg=160, caps=False, smooth=True)
revolve("cove", [(R_WALL - 0.10, 3.75), (R_WALL - 0.10, 3.81)], WA0, WA1, emissive("cove", "#FFE3D2", 1.0), seg=160, caps=False, smooth=True)
revolve("cove_lip", [(R_WALL, 3.7), (R_WALL - 0.16, 3.7), (R_WALL - 0.16, 3.74), (R_WALL, 3.74)], WA0, WA1, M_WALL_D, seg=160, caps=False, smooth=True)
for k in range(33):
    t = math.radians(WA0 + k * 7.5)
    rr = R_WALL - 0.012
    a = Vector((math.cos(t) * rr, math.sin(t) * rr, 0.28)); b = Vector((a.x, a.y, 3.7))
    cyl(f"wall_seam{k}", a, b, 0.012, M_WALL_D, seg=6)

# main wall display: the parent session, above the gap between the pods
# curved to follow the wall, so its ends never sink into it
WD_W, WD_H, WD_Z = 4.6, 4.6 * 420 / 1600, 2.78
WD_R = R_WALL - 0.12
half = WD_W / WD_R / 2
bm = bmesh.new(); uvl = bm.loops.layers.uv.new("UVMap"); N = 48; cols = []
for i in range(N + 1):
    t = math.pi / 2 + half - 2 * half * i / N          # left to right as seen from the room centre
    rs = WD_R - 0.035
    cols.append((bm.verts.new((math.cos(t) * rs, math.sin(t) * rs, WD_Z - WD_H / 2)),
                 bm.verts.new((math.cos(t) * rs, math.sin(t) * rs, WD_Z + WD_H / 2)), i / N))
for i in range(N):
    (b0, t0, u0), (b1, t1, u1) = cols[i], cols[i + 1]
    f = bm.faces.new((b0, b1, t1, t0))
    for loop, uvv in zip(f.loops, ((u0, 0), (u1, 0), (u1, 1), (u0, 1))): loop[uvl].uv = uvv
new_obj("wall_display", bm, None)
a_deg = math.degrees(half)
revolve("wall_display_frame", [(WD_R + 0.005, WD_Z - WD_H / 2 - 0.05), (WD_R - 0.03, WD_Z - WD_H / 2 - 0.05), (WD_R - 0.03, WD_Z + WD_H / 2 + 0.05), (WD_R + 0.005, WD_Z + WD_H / 2 + 0.05)],
        90 - a_deg - 0.6, 90 + a_deg + 0.6, M_BEZEL, seg=48)
revolve("wall_display_back", [(WD_R + 0.01, WD_Z - WD_H / 2 - 0.05), (R_WALL, WD_Z - WD_H / 2 - 0.05), (R_WALL, WD_Z + WD_H / 2 + 0.05), (WD_R + 0.01, WD_Z + WD_H / 2 + 0.05)],
        90 - a_deg - 0.6, 90 + a_deg + 0.6, M_WALL_D, seg=48)

# ================================================================= HOLO TABLE (workflow graph)
table_top_z = 0.96
revolve("table_base", [(0.0, 0.12), (0.9, 0.12), (0.9, 0.16), (0.68, 0.3), (0.64, 0.82), (1.12, 0.9), (1.25, 0.92), (1.27, table_top_z - 0.02), (1.25, table_top_z)],
        0, 360, M_CONSOLE, seg=160, caps=False, smooth=True)
disc("table_glass", (0, 0, table_top_z), 1.25, principled("table_glass", "#0D0F12", rough=0.16, spec=0.7))
torus("table_rim", (0, 0, table_top_z + 0.004), 1.245, 0.009, emissive("table_rim", PRIMARY, 2.4), seg=200, rseg=8)
M_GRID = emissive("holo_grid", "#8FA3B8", 0.9)
for r in (0.3, 0.6, 0.9, 1.1):
    torus(f"table_ring{r}", (0, 0, table_top_z + 0.003), r, 0.0035, M_GRID, seg=160, rseg=6)
for k in range(72):
    t = math.radians(k * 5)
    L = 0.06 if k % 3 else 0.12
    a = Vector((math.cos(t) * 1.18, math.sin(t) * 1.18, table_top_z + 0.004)); b = Vector((math.cos(t) * (1.18 - L), math.sin(t) * (1.18 - L), table_top_z + 0.004))
    cyl(f"tick{k}", a, b, 0.003, M_GRID, seg=4)
# phase sectors on the glass: Review (left arc), Verify (right arc)
revolve("sector_review", [(0.93, table_top_z + 0.002), (1.06, table_top_z + 0.002)], 101, 171, holo("sector_review", "#AFB1B6", 0.5), seg=60, caps=False)
revolve("sector_verify", [(0.93, table_top_z + 0.002), (1.06, table_top_z + 0.002)], 9, 79, holo("sector_verify", "#AFB1B6", 0.5), seg=60, caps=False)

# projection column
revolve("holo_cone", [(0.26, table_top_z + 0.01), (0.34, 2.3)], 0, 360, holo("holo_cone", "#E8C9B8", 0.3, fade=(table_top_z, 2.3), facing=0.9), seg=96, caps=False, smooth=True)
disc("holo_emitter", (0, 0, table_top_z + 0.006), 0.26, holo("emitter", PRIMARY, 0.9))
torus("emitter_ring", (0, 0, table_top_z + 0.01), 0.3, 0.012, emissive("emitter_ring", PRIMARY, 6.0), seg=64, rseg=8)

# graph: root (the session) -> Review ring -> Verify ring; nodes point at their stations
Z_ROOT, Z_R1, Z_R2 = 1.22, 1.62, 2.12
R_R1, R_R2 = 0.74, 0.92
M_LINE = emissive("holo_line", "#D5DCE4", 1.6)
M_LINE_DIM = holo("holo_line_dim", "#D5DCE4", 0.8)
M_RING = emissive("holo_ring", "#DCE3EA", 2.0)
cyl("spine", (0, 0, table_top_z + 0.02), (0, 0, Z_R2), 0.006, M_LINE)
sphere("root", (0, 0, Z_ROOT), 0.075, emissive("root", PRIMARY, 9.0))
torus("root_halo", (0, 0, Z_ROOT), 0.14, 0.006, emissive("root_halo", PRIMARY, 5.0), seg=64, rseg=6)
torus("ring_review", (0, 0, Z_R1), R_R1, 0.006, M_RING, seg=160, rseg=8)
torus("ring_verify", (0, 0, Z_R2), R_R2, 0.006, M_RING, seg=160, rseg=8)
# faint phase discs so each ring reads as a plane (a "pod" of the graph)
disc("pod_review", (0, 0, Z_R1), R_R1, holo("pod_disc", "#AFC0D2", 0.12), seg=128)
disc("pod_verify", (0, 0, Z_R2), R_R2, holo("pod_disc", "#AFC0D2", 0.12), seg=128)
# phase progress: Review is 1/3 done -> a success arc over a third of its ring, on the side facing the room
torus("review_progress", (0, 0, Z_R1), R_R1, 0.013, emissive("progress", SUCCESS, 6.0), arc=(205, 325), seg=160, rseg=8)
for a in (205, 325):
    t = math.radians(a)
    sphere(f"progress_cap{a}", (math.cos(t) * R_R1, math.sin(t) * R_R1, Z_R1), 0.016, emissive("progress", SUCCESS, 6.0), seg=12)
# faint secondary rings for depth
torus("ring_review_b", (0, 0, Z_R1 - 0.05), R_R1 * 0.96, 0.004, M_LINE_DIM, seg=160, rseg=6)
torus("ring_verify_b", (0, 0, Z_R2 - 0.05), R_R2 * 0.96, 0.004, M_LINE_DIM, seg=160, rseg=6)
# phase -> phase edge: a gentle helix from the Review ring up to the Verify ring
pts = []
for i in range(41):
    s = i / 40
    t = math.radians(100 - 40 * s)
    r = R_R1 + (R_R2 - R_R1) * s
    pts.append(Vector((math.cos(t) * r, math.sin(t) * r, Z_R1 + (Z_R2 - Z_R1) * (s * s * (3 - 2 * s)))))
for i in range(40):
    cyl(f"phase_edge{i}", pts[i], pts[i + 1], 0.007, emissive("phase_edge", PRIMARY, 4.0), seg=8, caps=False)

node_pos = {}
for st in STATIONS:
    t = math.radians(st["ang"])
    rr, zz = (R_R1, Z_R1) if st["phase"] == "Review" else (R_R2, Z_R2)
    p = Vector((math.cos(t) * rr, math.sin(t) * rr, zz))
    node_pos[st["key"]] = p
    # spoke from spine to node
    cyl(f"spoke_{st['key']}", (0, 0, zz), p, 0.004, M_LINE_DIM if st["state"] == "empty" else M_LINE, seg=6)
    ring_mw = Matrix.Translation(p) @ rot_z_to(Vector((0, -1, 0.35)))
    if st["state"] == "empty":
        torus(f"node_{st['key']}", None, 0.06, 0.009, emissive("node_empty", TEXT3, 1.6), mw=ring_mw, seg=48, rseg=6)
    elif st["state"] == "spawning":
        sphere(f"node_{st['key']}", p, 0.06, holo("node_spawn", st["col"], 3.0, facing=0.8))
        torus(f"node_{st['key']}_r", None, 0.11, 0.007, emissive("node_spawn_ring", st["col"], 6.0), mw=ring_mw, arc=(0, 250), seg=48, rseg=6)
    else:
        sphere(f"node_{st['key']}", p, 0.075, emissive(f"node_{st['key']}", st["col"], 6.0 if st["state"] != "done" else 3.0))
        if st["state"] == "done":
            torus(f"node_{st['key']}_r", None, 0.115, 0.008, emissive("node_done_ring", SUCCESS, 7.0), mw=ring_mw, seg=48, rseg=6)
        else:   # running: a primary "spinner" arc, as in the app
            torus(f"node_{st['key']}_r", None, 0.115, 0.007, emissive("node_spin", PRIMARY, 7.0), mw=ring_mw, arc=(20, 290), seg=48, rseg=6)
# root -> Review nodes (thin rising edges)
for st in STATIONS:
    if st["phase"] != "Review": continue
    a = Vector((0, 0, Z_ROOT)); b = node_pos[st["key"]]
    prev = a
    for i in range(1, 21):
        s = i / 20
        q = a.lerp(b, s); q.z = Z_ROOT + (b.z - Z_ROOT) * (s ** 0.6)
        cyl(f"edge_root_{st['key']}_{i}", prev, q, 0.0035, M_LINE_DIM, seg=6, caps=False); prev = q

# ================================================================= STATIONS
# continuous curved consoles, one per pod
# desk slab overhangs a knee well; the console body sits back under the monitors
SLAB = [(4.95, 0.715), (4.31, 0.715), (4.28, 0.74), (4.31, 0.765)]
TOP = [(4.31, 0.765), (5.12, 0.765)]
BODY = [(5.0, 0.0), (5.0, 0.05), (4.95, 0.07), (4.95, 0.715)]
BACK = [(5.12, 0.765), (5.16, 0.80), (5.22, 1.00), (5.34, 1.00), (5.40, 0.94), (5.40, 0.0)]
for pod, (a0, a1) in {"review": (101, 171), "verify": (9, 79)}.items():
    revolve(f"slab_{pod}", SLAB, a0, a1, M_CONSOLE)
    revolve(f"desk_{pod}", TOP, a0, a1, M_DESKTOP, caps=False)
    revolve(f"body_{pod}", BODY, a0, a1, M_CONSOLE)
    revolve(f"console_back_{pod}", BACK, a0, a1, M_CONSOLE)
    # toe-kick light line (neutral) under the knee well; per-station colour strips are added below
    revolve(f"toe_{pod}", [(4.945, 0.035), (4.945, 0.05)], a0 + 0.5, a1 - 0.5, emissive("toe", "#9AA3AD", 1.5), caps=False)

anchors = {}
MON_W, MON_H, MON_Z = 1.52, 0.95, 1.315
for st in STATIONS:
    k, col, state = st["key"], st["col"], st["state"]
    M = frame(st["ang"])
    live = state != "empty"
    # identity strip on the console front, under the lip
    revolve(f"strip_{k}", [(4.276, 0.733), (4.276, 0.747)], st["ang"] - 10, st["ang"] + 10,
            emissive(f"strip_{k}", col, 4.0 if live else 0.6), caps=False)
    # floor trace from the dais to the chair
    t = math.radians(st["ang"]); u2 = Vector((math.cos(t), math.sin(t)))
    tr_mat = (holo(f"trace_{k}", col, 3.0, dash=9.0) if state == "spawning" else
              holo("trace_empty", TEXT3, 0.7, dash=7.0) if state == "empty" else
              emissive(f"trace_{k}", col, 1.3 if state == "done" else 2.6))
    strip(f"trace_{k}", u2 * 1.84, u2 * 3.35, 0.035, tr_mat, z=0.004)
    sphere(f"trace_end_{k}", (u2.x * 3.38, u2.y * 3.38, 0.0), 0.04, emissive(f"trace_end_{k}", col if live else TEXT3, 4.0 if live else 1.0), scale=(1, 1, 0.25))

    # monitor: 16:10 panel standing on the desk, tilted back 7 degrees
    mw_mon = M @ Matrix.Translation((0, 1.02, MON_Z)) @ Matrix.Rotation(math.radians(-7), 4, "X")
    sw, sh = MON_W, MON_H
    box(f"bezel_{k}", (sw + 0.05, 0.035, sh + 0.05), M_BEZEL, mw_mon @ Matrix.Translation((0, 0.02, 0)), bev=0.008)
    bm = bmesh.new()
    vs = [bm.verts.new(v) for v in ((-sw / 2, 0, -sh / 2), (sw / 2, 0, -sh / 2), (sw / 2, 0, sh / 2), (-sw / 2, 0, sh / 2))]
    f = bm.faces.new(vs)
    uv = bm.loops.layers.uv.new("UVMap")
    for loop, (uu, vv) in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
        loop[uv].uv = (uu, vv)
    # winding gives a -y normal: the face looks at the room centre, u runs left->right for a viewer there
    scr = new_obj(f"screen_{k}", bm, screen_mat(f"screen_{k}", st["screen"], 1.45), mw=mw_mon @ Matrix.Translation((0, -0.0005, 0)))
    # monitor arm and foot
    box(f"arm_{k}", (0.08, 0.05, 0.46), M_METAL, M @ Matrix.Translation((0, 1.08, 1.0)), bev=0.01)
    box(f"foot_{k}", (0.34, 0.2, 0.02), M_METAL, M @ Matrix.Translation((0, 1.08, 0.775)), bev=0.006)
    # keyboard + trackpad
    box(f"kb_{k}", (0.46, 0.15, 0.018), M_KEYS, M @ Matrix.Translation((-0.04, 0.60, 0.775)), bev=0.004)
    box(f"pad_{k}", (0.12, 0.10, 0.008), M_KEYS, M @ Matrix.Translation((0.30, 0.60, 0.771)), bev=0.003)
    # monitor light spill onto the agent and desk
    if live:
        lc = {"A": "#A9BDD6", "B": "#C9B9A0", "C": "#BFC3C8", "D": "#7FD3DC", "E": "#8FD4AC"}[k]
        ld = bpy.data.lights.new(f"monlight_{k}", "AREA"); ld.shape = "RECTANGLE"; ld.size = 1.4; ld.size_y = 0.85
        ld.energy = {"A": 42, "D": 40}.get(k, 55); ld.color = srgb(lc)[:3]
        lo = bpy.data.objects.new(f"monlight_{k}", ld); col_main.objects.link(lo)
        # area lights emit along -Z; aim at the chair
        lo.matrix_world = mw_mon @ Matrix.Translation((0, -0.08, 0)) @ Matrix.Rotation(math.radians(-90), 4, "X")

    # chair (pushed back and turned for the relaxed pose, tucked in for the empty desk)
    cy, cyaw = {"done": (-0.32, -16), "empty": (0.22, 0), "spawning": (-0.05, 0)}.get(state, (0.0, 0))
    Mc = M @ Matrix.Translation((0.0, cy, 0)) @ Matrix.Rotation(math.radians(cyaw), 4, "Z")
    for j in range(5):
        a = math.radians(j * 72 + 18)
        p0 = P(Mc, 0, 0, 0.07); p1 = P(Mc, math.cos(a) * 0.30, math.sin(a) * 0.30, 0.05)
        cyl(f"chair_leg_{k}{j}", p0, p1, 0.018, M_METAL, seg=8)
        sphere(f"chair_wheel_{k}{j}", P(Mc, math.cos(a) * 0.30, math.sin(a) * 0.30, 0.03), 0.03, M_CHAIR, seg=12)
    cyl(f"chair_post_{k}", P(Mc, 0, 0, 0.07), P(Mc, 0, 0, 0.42), 0.03, M_METAL, seg=12)
    box(f"chair_seat_{k}", (0.50, 0.48, 0.08), M_CHAIR_SEAT, Mc @ Matrix.Translation((0, 0.02, 0.46)), bev=0.03)
    Mb = Mc @ Matrix.Translation((0, -0.25, 0.80)) @ Matrix.Rotation(math.radians(-10), 4, "X")
    box(f"chair_back_{k}", (0.46, 0.07, 0.56), M_CHAIR_SEAT, Mb, bev=0.03)
    cyl(f"chair_spine_{k}", P(Mc, 0, -0.22, 0.46), P(Mc, 0, -0.27, 0.60), 0.02, M_METAL, seg=8)
    # thin identity line on the chair back (visible from the table side)
    box(f"chair_tag_{k}", (0.30, 0.004, 0.018), emissive(f"chairtag_{k}", col, 3.0 if live else 0.3), Mb @ Matrix.Translation((0, -0.037, 0.2)))

    # ---- the agent
    if state != "empty":
        skin = M_SKIN if state != "spawning" else holo("spawn_body", col, 3.4, fade=(0.0, 1.6), stripes=16, facing=1.0)
        Ma = Mc
        pose = {
            # pelvis, chest, head, (shoulder->elbow->hand) R, L, knees, ankles
            "typing": dict(pel=(0, 0.02, 0.60), chest=(0, 0.12, 1.04), head=(0, 0.21, 1.25),
                           eR=(0.25, 0.26, 0.83), hR=(0.10, 0.56, 0.80), eL=(-0.25, 0.26, 0.83), hL=(-0.16, 0.56, 0.80),
                           kR=(0.11, 0.46, 0.55), aR=(0.12, 0.50, 0.08), kL=(-0.11, 0.46, 0.55), aL=(-0.13, 0.42, 0.08)),
            "review": dict(pel=(0, 0.02, 0.60), chest=(0, 0.10, 1.05), head=(0.03, 0.19, 1.25),
                           eR=(0.20, 0.44, 0.80), hR=(0.07, 0.26, 1.12), eL=(-0.26, 0.24, 0.84), hL=(-0.20, 0.56, 0.80),
                           kR=(0.11, 0.46, 0.55), aR=(0.12, 0.50, 0.08), kL=(-0.12, 0.44, 0.55), aL=(-0.16, 0.40, 0.08)),
            "tests":  dict(pel=(0, 0.0, 0.60), chest=(0, 0.02, 1.06), head=(0, 0.07, 1.28),
                           eR=(0.25, 0.22, 0.82), hR=(0.30, 0.56, 0.80), eL=(-0.24, 0.02, 0.80), hL=(-0.10, 0.30, 0.68),
                           kR=(0.13, 0.46, 0.55), aR=(0.15, 0.52, 0.08), kL=(-0.11, 0.46, 0.55), aL=(-0.10, 0.50, 0.08)),
            "done":   dict(pel=(0, 0.04, 0.58), chest=(0, -0.08, 1.02), head=(0, -0.12, 1.23),
                           eR=(0.33, -0.02, 1.25), hR=(0.07, -0.20, 1.26), eL=(-0.33, -0.02, 1.25), hL=(-0.07, -0.20, 1.26),
                           kR=(0.10, 0.48, 0.50), aR=(0.06, 0.92, 0.09), kL=(-0.10, 0.48, 0.52), aL=(-0.02, 0.95, 0.12)),
            "spawning": dict(pel=(0, 0.02, 0.60), chest=(0, 0.05, 1.06), head=(0, 0.08, 1.28),
                           eR=(0.24, 0.12, 0.80), hR=(0.18, 0.40, 0.68), eL=(-0.24, 0.12, 0.80), hL=(-0.18, 0.40, 0.68),
                           kR=(0.11, 0.46, 0.55), aR=(0.12, 0.50, 0.08), kL=(-0.11, 0.46, 0.55), aL=(-0.12, 0.50, 0.08)),
        }[state]
        L_ = lambda v: P(Ma, *v)
        pel, chest, head = L_(pose["pel"]), L_(pose["chest"]), L_(pose["head"])
        # torso: pelvis block, tapered trunk, chest
        up = (chest - pel)
        rgt = (Mc.to_3x3() @ Vector((1, 0, 0))).normalized()
        sphere(f"pelvis_{k}", None, 1, skin, mw=Matrix.Translation(pel) @ basis(rgt, up) @ Matrix.Diagonal((0.165, 0.13, 0.11, 1)))
        cyl(f"trunk_{k}", pel + up * 0.1, chest - up * 0.05, 0.135, skin, r2=0.17, seg=24)
        sphere(f"chest_{k}", None, 1, skin, mw=Matrix.Translation(chest - up * 0.08) @ basis(rgt, up) @ Matrix.Diagonal((0.2, 0.13, 0.14, 1)))
        neck = chest + up.normalized() * 0.06
        cyl(f"neck_{k}", chest - up * 0.05, head - (head - neck).normalized() * 0.08, 0.045, skin, seg=12)
        sphere(f"head_{k}", None, 1, skin, mw=Matrix.Translation(head) @ basis(rgt, head - neck) @ Matrix.Diagonal((0.095, 0.105, 0.12, 1)))
        # headset: band over the head + glowing ear pieces in the agent colour
        hup = (head - neck).normalized()
        # torus in the plane spanned by right & up: build in XY, map X->right, Y->up
        b3 = basis(rgt, hup.cross(rgt) * -1)   # x = right, z = backward, so y = up
        band_mw = Matrix.Translation(head) @ b3
        torus(f"headset_{k}", None, 0.118, 0.012, M_SKIN_DARK if state != "spawning" else skin, mw=band_mw, arc=(-8, 188), seg=48, rseg=8)
        for sgn in (-1, 1):
            ep = head + rgt * (0.105 * sgn)
            cyl(f"ear_{k}{sgn}", ep - rgt * 0.02 * sgn, ep + rgt * 0.025 * sgn, 0.042, M_SKIN_DARK if state != "spawning" else skin, seg=20)
            torus(f"earglow_{k}{sgn}", None, 0.036, 0.007, emissive(f"ear_{k}", col, 6.5),
                  mw=Matrix.Translation(ep + rgt * 0.027 * sgn) @ rot_z_to(rgt), seg=32, rseg=6)
        # arms and legs
        shR, shL = chest + rgt * 0.19 + up.normalized() * 0.02, chest - rgt * 0.19 + up.normalized() * 0.02
        for side, shp in (("R", shR), ("L", shL)):
            e, h = L_(pose["e" + side]), L_(pose["h" + side])
            limb(f"uarm_{k}{side}", shp, e, 0.058, 0.047, skin)
            limb(f"farm_{k}{side}", e, h, 0.045, 0.036, skin)
            sphere(f"hand_{k}{side}", h, 0.045, skin, scale=(0.9, 1.2, 0.7))
            hip = pel + rgt * (0.1 if side == "R" else -0.1)
            kn, an = L_(pose["k" + side]), L_(pose["a" + side])
            limb(f"thigh_{k}{side}", hip, kn, 0.078, 0.06, skin)
            limb(f"shin_{k}{side}", kn, an, 0.055, 0.042, skin)
            fdir = (M.to_3x3() @ Vector((0, 1, 0)))
            sphere(f"foot_{k}{side}", an + fdir * 0.06 - Vector((0, 0, 0.04)), 1, skin if state != "spawning" else skin,
                   mw=Matrix.Translation(an + fdir * 0.06 - Vector((0, 0, 0.045))) @ Matrix.Rotation(math.radians(st["ang"] - 90 + cyaw), 4, "Z") @ Matrix.Diagonal((0.05, 0.12, 0.04, 1)))

    # ---- spawn effect at D
    if state == "spawning":
        base = P(Mc, 0, 0.12, 0)
        torus("spawn_ring", (base.x, base.y, 0.012), 0.66, 0.012, emissive("spawn_ring", col, 9.0), seg=128, rseg=8)
        torus("spawn_ring2", (base.x, base.y, 0.012), 0.76, 0.005, holo("spawn_ring2", col, 3.0, dash=0), arc=(0, 300), seg=128, rseg=6)
        disc("spawn_floor", (base.x, base.y, 0.006), 0.66, holo("spawn_floor", col, 0.45))
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=False, segments=64, radius1=0.64, radius2=0.62, depth=2.0)
        beam = new_obj("spawn_beam", bm, holo("spawn_beam", col, 0.55, fade=(0.0, 2.0), facing=1.0), smooth=True,
                       mw=Matrix.Translation((base.x, base.y, 1.0)))
        for i, (dx, dy, z, s) in enumerate([(0.3, 0.1, 0.5, 0.012), (-0.35, 0.2, 0.9, 0.009), (0.1, -0.4, 1.3, 0.011), (-0.2, -0.3, 1.7, 0.008),
                                            (0.42, -0.1, 1.1, 0.007), (-0.05, 0.45, 1.5, 0.01), (0.25, 0.35, 1.95, 0.007)]):
            sphere(f"mote{i}", (base.x + dx, base.y + dy, z), s, emissive("mote", col, 12.0), seg=8)
        pl = bpy.data.lights.new("spawn_light", "POINT"); pl.energy = 60; pl.color = srgb(col)[:3]; pl.shadow_soft_size = 0.4
        po = bpy.data.objects.new("spawn_light", pl); col_main.objects.link(po); po.location = (base.x, base.y, 1.0)
    if state == "empty":
        # standby LED on the dark monitor
        sphere("standby_F", P(M, 0.70, 0.995, 0.86), 0.009, emissive("standby", WARNING, 8.0), seg=8)

    anchors[k] = dict(label=P(M, 0, 1.08, MON_Z + MON_H / 2 + 0.1), floor=P(M, 0, -0.55, 0.0), node=node_pos[k],
                      **{f"c{i}": (mw_mon @ Vector((x * sw / 2, -0.001, z * sh / 2, 1))).to_3d() for i, (x, z) in enumerate(((-1, 1), (1, 1), (1, -1), (-1, -1)))})

bpy.data.objects["wall_display"].data.materials.append(screen_mat("screen_W", "W.png", 1.25))

# phase labels are drawn by the DOM overlay (render.mjs compose) at projected anchors, as a live build would
CAM_OVER = Vector((0.0, -7.7, 5.05))

# ================================================================= LIGHTS + WORLD
world = bpy.data.worlds.new("w"); scene.world = world; world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = srgb("#0B0C0E")
world.node_tree.nodes["Background"].inputs[1].default_value = 1.0

def area(name, loc, rot, size, energy, color="#FFFFFF", shape="DISK", size_y=None):
    ld = bpy.data.lights.new(name, "AREA"); ld.shape = shape; ld.size = size
    if size_y: ld.size_y = size_y
    ld.energy = energy; ld.color = srgb(color)[:3]
    o = bpy.data.objects.new(name, ld); col_main.objects.link(o); o.location = loc; o.rotation_euler = rot
    return o

area("sky", (0, 0.5, 5.2), (0, 0, 0), 9.0, 520, "#DDE3EA")
pl = bpy.data.lights.new("holo_light", "POINT"); pl.energy = 220; pl.color = srgb("#FFD9C4")[:3]; pl.shadow_soft_size = 0.8
po = bpy.data.objects.new("holo_light", pl); col_main.objects.link(po); po.location = (0, 0, 1.7)
# soft wash on the far wall
for i, a in enumerate((40, 90, 140)):
    t = math.radians(a)
    sp = bpy.data.lights.new(f"wash{i}", "SPOT"); sp.energy = 260; sp.spot_size = math.radians(70); sp.spot_blend = 0.9
    sp.color = srgb("#E8DCCF")[:3]; sp.shadow_soft_size = 0.5
    so = bpy.data.objects.new(f"wash{i}", sp); col_main.objects.link(so)
    so.location = (math.cos(t) * 5.6, math.sin(t) * 5.6, 4.3)
    d = Vector((math.cos(t) * R_WALL, math.sin(t) * R_WALL, 1.6)) - so.location
    so.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

# ================================================================= CAMERAS
def camera(name, loc, target, lens, dof=None):
    cd = bpy.data.cameras.new(name); cd.lens = lens; cd.sensor_width = 36
    if dof and not os.environ.get("CR_NODOF"):
        cd.dof.use_dof = True; cd.dof.focus_distance = dof[0]; cd.dof.aperture_fstop = dof[1]
    co = bpy.data.objects.new(name, cd); col_main.objects.link(co)
    co.location = loc
    co.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat("-Z", "Y").to_euler()
    return co

cam_over = camera("cam_overview", tuple(CAM_OVER), (0.0, 2.05, 1.0), 27)
MA = frame(136)
mon_c = P(MA, 0, 1.02, MON_Z)
# over the agent's shoulder: the eye sits high enough that the head frames the lower left without covering
# the diff. Instead of aiming the camera down at the monitor (which keystones the rows so they fan out),
# it looks almost straight along the screen's normal (the screen leans back 7 deg) and a lens shift frames
# the monitor - a tilt-shift view, so the diff rows stay level and read like the real panel would.
# CR_CAM = "eye x,y,z (station A frame), pitch down deg, yaw left deg" overrides the framing for experiments
_cc = [float(v) for v in os.environ.get("CR_CAM", "0.56,-0.42,1.85,8.5,3").split(",")]
cam_eye = P(MA, _cc[0], _cc[1], _cc[2])
_dy = 1.02 - _cc[1]
_look = P(MA, _cc[0] - _dy * math.tan(math.radians(_cc[4])), 1.02, _cc[2] - _dy * math.tan(math.radians(_cc[3])))
cam_close = camera("cam_closeup", cam_eye, _look, 26, dof=((mon_c - cam_eye).length, 2.2))

# ================================================================= RENDER SETTINGS + COMPOSITOR
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x, scene.render.resolution_y = W, H
scene.render.resolution_percentage = 100
scene.eevee.taa_render_samples = SAMPLES
scene.eevee.use_raytracing = not os.environ.get("CR_NORT")
scene.eevee.ray_tracing_options.resolution_scale = "1"
scene.eevee.use_shadows = True
scene.eevee.clamp_surface_indirect = 10.0
scene.view_settings.view_transform = "AgX"
scene.view_settings.exposure = 0.35
scene.render.image_settings.file_format = "PNG"

tree = bpy.data.node_groups.new("Comp", "CompositorNodeTree")
scene.compositing_node_group = tree
tree.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
rl = tree.nodes.new("CompositorNodeRLayers")
gl = tree.nodes.new("CompositorNodeGlare")
gl.inputs["Type"].default_value = "Bloom"
gl.inputs["Threshold"].default_value = 1.2
gl.inputs["Strength"].default_value = 0.35
gl.inputs["Size"].default_value = 0.55
out = tree.nodes.new("NodeGroupOutput")
tree.links.new(rl.outputs["Image"], gl.inputs["Image"])
tree.links.new(gl.outputs["Image"], out.inputs[0])

bpy.context.view_layer.update()   # camera matrices must be evaluated before projecting

# closeup framing: monitor A centred at (FR_U, FR_V) of the frame and FR_W of its width, left of the inspector
_mwA = MA @ Matrix.Translation((0, 1.02, MON_Z)) @ Matrix.Rotation(math.radians(-7), 4, "X")
_cornA = [(_mwA @ Vector((x * MON_W / 2, 0, z * MON_H / 2, 1))).to_3d() for x, z in ((-1, 1), (1, 1), (1, -1), (-1, -1))]
FR_U, FR_V, FR_W = 606 / W, 1 - 490 / H, 1130 / W
for _ in range(6):
    bpy.context.view_layer.update()
    pts = [world_to_camera_view(scene, cam_close, c) for c in _cornA]
    u0, u1 = min(p.x for p in pts), max(p.x for p in pts)
    v0, v1 = min(p.y for p in pts), max(p.y for p in pts)
    cam_close.data.lens *= FR_W / (u1 - u0)
    bpy.context.view_layer.update()
    pts = [world_to_camera_view(scene, cam_close, c) for c in _cornA]
    uc = (min(p.x for p in pts) + max(p.x for p in pts)) / 2; vc = (min(p.y for p in pts) + max(p.y for p in pts)) / 2
    cam_close.data.shift_x += (uc - FR_U)
    cam_close.data.shift_y += (vc - FR_V) * H / W
bpy.context.view_layer.update()
print("closeup lens %.1f shift %.3f %.3f" % (cam_close.data.lens, cam_close.data.shift_x, cam_close.data.shift_y))

def project(cam, p):
    v = world_to_camera_view(scene, cam, Vector(p))
    return [round(v.x * W, 1), round((1 - v.y) * H, 1), round(v.z, 3)]

meta = {"overview": {}, "closeup": {}}
for k, a in anchors.items():
    meta["overview"][k] = {n: project(cam_over, p) for n, p in a.items()}
meta["overview"]["phase_review"] = project(cam_over, (-R_R1, 0, Z_R1))
meta["overview"]["phase_verify"] = project(cam_over, (R_R2, 0, Z_R2))
meta["overview"]["wall_display"] = project(cam_over, (0, WD_R, WD_Z + WD_H / 2))
meta["overview"]["root"] = project(cam_over, (0, 0, Z_ROOT))
sw2, sh2 = MON_W / 2, MON_H / 2
mw_monA = MA @ Matrix.Translation((0, 1.02, MON_Z)) @ Matrix.Rotation(math.radians(-7), 4, "X")
meta["closeup"]["screen"] = [project(cam_close, (mw_monA @ Vector((x, 0, z, 1))).to_3d()) for x, z in ((-sw2, sh2), (sw2, sh2), (sw2, -sh2), (-sw2, -sh2))]
with open(os.path.join(BUILD, "anchors.json"), "w") as fh:
    json.dump(meta, fh, indent=1)

for name, cam in (("overview", cam_over), ("closeup", cam_close)):
    if ONLY and ONLY != name: continue
    scene.camera = cam
    scene.render.filepath = os.path.join(BUILD, f"render_{name}.png")
    bpy.ops.render.render(write_still=True)
    print("rendered", name)
