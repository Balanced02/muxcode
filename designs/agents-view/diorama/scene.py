# Floating diorama: a cut-away office block for MuxCode's Agents tab (design sample, not product code).
#
#   node render.mjs              (all three steps below)
#   node render.mjs screens      (monitor textures -> build/tex/)
#   "/Applications/Blender.app/Contents/MacOS/Blender" --background --factory-startup --python scene.py -- [overview] [closeup] [--quick]
#   node render.mjs compose      (renders + in-app overlay -> overview.png, closeup.png)
#
# Every object is placed with an explicit WORLD matrix (desk frame @ part offset). Nothing is parented, so nothing can
# be double-offset. All paths are under designs/exports/agents-view/diorama/ (gitignored): reads build/tex/*.png, writes
# build/overview_raw.png, build/closeup_raw.png and build/labels.json (2D anchors for compose.html).
import bpy, bmesh, math, os, sys, json, random, warnings
warnings.filterwarnings("ignore", category=DeprecationWarning)
from mathutils import Vector, Matrix, Euler
from bpy_extras.object_utils import world_to_camera_view

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
FONTS = os.path.join(ROOT, "node_modules/@expo-google-fonts")
OUT = os.path.join(ROOT, "designs", "exports", "agents-view", os.path.basename(HERE))
BUILD = os.path.join(OUT, "build")
os.makedirs(BUILD, exist_ok=True)

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
QUICK = "--quick" in argv
SHOTS = [a for a in argv if not a.startswith("--")] or ["overview", "closeup"]
random.seed(7)

# ---------------------------------------------------------------- reset
for ob in list(bpy.data.objects):
    bpy.data.objects.remove(ob, do_unlink=True)
for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.curves, bpy.data.lights, bpy.data.cameras):
    for d in list(coll):
        coll.remove(d)
scene = bpy.context.scene
COL = scene.collection


def hexc(h, a=1.0):
    h = h.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return (*lin, a)


def try_set(obj, attr, val):
    try:
        setattr(obj, attr, val)
        return True
    except Exception as e:  # API drift between Blender versions: report, keep going
        print("skip", attr, e)
        return False


# ---------------------------------------------------------------- materials
MATS = {}


def principled(m):
    return next(n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED")


def mat(name, color, rough=0.5, metal=0.0, coat=0.0, emit=None, emit_strength=0.0, spec=0.5):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    b = principled(m)
    b.inputs["Base Color"].default_value = hexc(color)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    b.inputs["Coat Weight"].default_value = coat
    b.inputs["Coat Roughness"].default_value = 0.15
    b.inputs["Specular IOR Level"].default_value = spec
    if emit:
        b.inputs["Emission Color"].default_value = hexc(emit)
        b.inputs["Emission Strength"].default_value = emit_strength
    MATS[name] = m
    return m


def emissive(name, color, strength=1.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = hexc(color)
    em.inputs["Strength"].default_value = strength
    nt.links.new(em.outputs[0], out.inputs[0])
    MATS[name] = m
    return m


def screen_mat(name, image_path, strength=1.0):
    """Monitor glass: the rendered UI as emission (exact colours under the Standard view) plus a faint gloss."""
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    nt = m.node_tree
    b = principled(m)
    b.inputs["Base Color"].default_value = (0.0, 0.0, 0.0, 1)
    b.inputs["Roughness"].default_value = 0.28
    b.inputs["Specular IOR Level"].default_value = 0.08
    img = bpy.data.images.load(image_path)
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Cubic"
    nt.links.new(tex.outputs["Color"], b.inputs["Emission Color"])
    b.inputs["Emission Strength"].default_value = strength
    return m


def wood_mat():
    m = bpy.data.materials.new("floor_wood")
    try_set(m, "use_nodes", True)
    nt = m.node_tree
    b = principled(m)
    b.inputs["Roughness"].default_value = 0.55
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.0, 1.0, 1.0)
    br = nt.nodes.new("ShaderNodeTexBrick")
    br.offset = 0.37
    br.squash = 1.0
    br.inputs["Color1"].default_value = hexc("#B28A66")
    br.inputs["Color2"].default_value = hexc("#A07957")
    br.inputs["Mortar"].default_value = hexc("#6E5038")
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Mortar Size"].default_value = 0.012
    br.inputs["Brick Width"].default_value = 2.2
    br.inputs["Row Height"].default_value = 0.34
    br.inputs["Bias"].default_value = 0.0
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 3.0
    nz.inputs["Detail"].default_value = 6.0
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 0.18
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], br.inputs["Vector"])
    nt.links.new(mp.outputs["Vector"], nz.inputs["Vector"])
    nt.links.new(br.outputs["Color"], mix.inputs["A"])
    nt.links.new(nz.outputs["Color"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], b.inputs["Base Color"])
    return m


def hatch_mat(name, base, line, scale=5.0):
    """Section cut: architectural diagonal hatching on the slab's concrete cut faces."""
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    nt = m.node_tree
    b = principled(m)
    b.inputs["Roughness"].default_value = 0.85
    tc = nt.nodes.new("ShaderNodeTexCoord")
    wv = nt.nodes.new("ShaderNodeTexWave")
    wv.wave_type = "BANDS"
    wv.bands_direction = "DIAGONAL"
    wv.wave_profile = "SAW"
    wv.inputs["Scale"].default_value = scale
    wv.inputs["Distortion"].default_value = 0.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = hexc(line)
    ramp.color_ramp.elements[1].position = 0.1
    ramp.color_ramp.elements[1].color = hexc(base)
    ramp.color_ramp.interpolation = "CONSTANT"
    nz = nt.nodes.new("ShaderNodeTexNoise")
    nz.inputs["Scale"].default_value = 40.0
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "OVERLAY"
    mix.inputs["Factor"].default_value = 0.12
    nt.links.new(tc.outputs["Object"], wv.inputs["Vector"])
    nt.links.new(wv.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], mix.inputs["A"])
    nt.links.new(nz.outputs["Color"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], b.inputs["Base Color"])
    return m


def brick_mat(name, c1, c2, mortar, width, row, mortar_size=0.02, rough=0.6):
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    nt = m.node_tree
    b = principled(m)
    b.inputs["Roughness"].default_value = rough
    tc = nt.nodes.new("ShaderNodeTexCoord")
    br = nt.nodes.new("ShaderNodeTexBrick")
    br.offset = 0.0
    br.inputs["Color1"].default_value = hexc(c1)
    br.inputs["Color2"].default_value = hexc(c2)
    br.inputs["Mortar"].default_value = hexc(mortar)
    br.inputs["Scale"].default_value = 1.0
    br.inputs["Mortar Size"].default_value = mortar_size
    br.inputs["Brick Width"].default_value = width
    br.inputs["Row Height"].default_value = row
    nt.links.new(tc.outputs["Object"], br.inputs["Vector"])
    nt.links.new(br.outputs["Color"], b.inputs["Base Color"])
    return m


def fade_mat(name, color, z0, z1, a0, a1, strength=2.0, bands=0.0):
    """Emission that fades with world height (spawn beam, materialising agent). Blended."""
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    try_set(m, "surface_render_method", "BLENDED")
    try_set(m, "use_backface_culling", False)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = z0
    mr.inputs["From Max"].default_value = z1
    mr.inputs["To Min"].default_value = a0
    mr.inputs["To Max"].default_value = a1
    nt.links.new(geo.outputs["Position"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    fac = mr.outputs["Result"]
    if bands > 0:
        wv = nt.nodes.new("ShaderNodeTexWave")
        wv.bands_direction = "Z"
        wv.inputs["Scale"].default_value = bands
        wv.inputs["Distortion"].default_value = 0.0
        mul = nt.nodes.new("ShaderNodeMath")
        mul.operation = "MULTIPLY"
        mix = nt.nodes.new("ShaderNodeMapRange")
        mix.inputs["To Min"].default_value = 0.55
        mix.inputs["To Max"].default_value = 1.0
        nt.links.new(geo.outputs["Position"], wv.inputs["Vector"])
        nt.links.new(wv.outputs["Fac"], mix.inputs["Value"])
        nt.links.new(fac, mul.inputs[0])
        nt.links.new(mix.outputs["Result"], mul.inputs[1])
        fac = mul.outputs[0]
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = hexc(color)
    em.inputs["Strength"].default_value = strength
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mx = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(fac, mx.inputs["Fac"])
    nt.links.new(tr.outputs[0], mx.inputs[1])
    nt.links.new(em.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], out.inputs[0])
    return m


def holo_mat(name, color):
    """The agent that is still arriving: solid vinyl at the feet, fading to a scanline ghost at the head."""
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    try_set(m, "surface_render_method", "BLENDED")
    nt = m.node_tree
    b = principled(m)
    b.inputs["Base Color"].default_value = hexc(color)
    b.inputs["Roughness"].default_value = 0.35
    b.inputs["Emission Color"].default_value = hexc(color)
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    a = nt.nodes.new("ShaderNodeMapRange")
    a.inputs["From Min"].default_value = 0.55
    a.inputs["From Max"].default_value = 1.75
    a.inputs["To Min"].default_value = 1.0
    a.inputs["To Max"].default_value = 0.18
    e = nt.nodes.new("ShaderNodeMapRange")
    e.inputs["From Min"].default_value = 0.4
    e.inputs["From Max"].default_value = 1.7
    e.inputs["To Min"].default_value = 0.2
    e.inputs["To Max"].default_value = 2.2
    wv = nt.nodes.new("ShaderNodeTexWave")
    wv.bands_direction = "Z"
    wv.inputs["Scale"].default_value = 9.0
    wv.inputs["Distortion"].default_value = 0.0
    wr = nt.nodes.new("ShaderNodeMapRange")
    wr.inputs["To Min"].default_value = 0.45
    wr.inputs["To Max"].default_value = 1.0
    mul = nt.nodes.new("ShaderNodeMath")
    mul.operation = "MULTIPLY"
    mul.use_clamp = True
    nt.links.new(geo.outputs["Position"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], a.inputs["Value"])
    nt.links.new(sep.outputs["Z"], e.inputs["Value"])
    nt.links.new(geo.outputs["Position"], wv.inputs["Vector"])
    nt.links.new(wv.outputs["Fac"], wr.inputs["Value"])
    nt.links.new(a.outputs["Result"], mul.inputs[0])
    nt.links.new(wr.outputs["Result"], mul.inputs[1])
    nt.links.new(mul.outputs[0], b.inputs["Alpha"])
    nt.links.new(e.outputs["Result"], b.inputs["Emission Strength"])
    return m


def radial_mat(name, color, strength=2.0, power=2.0):
    """Floor glow disc: emission with a radial alpha falloff (UV centred)."""
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    try_set(m, "surface_render_method", "BLENDED")
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    ln = nt.nodes.new("ShaderNodeVectorMath")
    ln.operation = "LENGTH"
    inv = nt.nodes.new("ShaderNodeMapRange")
    inv.inputs["From Min"].default_value = 0.0
    inv.inputs["From Max"].default_value = 1.0
    inv.inputs["To Min"].default_value = 1.0
    inv.inputs["To Max"].default_value = 0.0
    pw = nt.nodes.new("ShaderNodeMath")
    pw.operation = "POWER"
    pw.inputs[1].default_value = power
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = hexc(color)
    em.inputs["Strength"].default_value = strength
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mx = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(tc.outputs["Object"], ln.inputs[0])
    nt.links.new(ln.outputs["Value"], inv.inputs["Value"])
    nt.links.new(inv.outputs["Result"], pw.inputs[0])
    nt.links.new(pw.outputs[0], mx.inputs["Fac"])
    nt.links.new(tr.outputs[0], mx.inputs[1])
    nt.links.new(em.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], out.inputs[0])
    return m


def gradient_emit(name, top, bottom, strength=1.0, z0=0.0, z1=1.0):
    m = bpy.data.materials.new(name)
    try_set(m, "use_nodes", True)
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.inputs["From Min"].default_value = z0
    mr.inputs["From Max"].default_value = z1
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = hexc(bottom)
    ramp.color_ramp.elements[1].color = hexc(top)
    ramp.color_ramp.elements[1].position = 0.75
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Strength"].default_value = strength
    nt.links.new(tc.outputs["Object"], sep.inputs[0])
    nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
    nt.links.new(mr.outputs["Result"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], em.inputs["Color"])
    nt.links.new(em.outputs[0], out.inputs[0])
    return m


# ---------------------------------------------------------------- geometry helpers
def T(x, y=0.0, z=0.0):
    if isinstance(x, (tuple, list, Vector)):
        return Matrix.Translation(Vector(x))
    return Matrix.Translation(Vector((x, y, z)))


def R(x=0.0, y=0.0, z=0.0):
    return Euler((math.radians(x), math.radians(y), math.radians(z)), "XYZ").to_matrix().to_4x4()


def S(x, y=None, z=None):
    y = x if y is None else y
    z = x if z is None else z
    return Matrix.Diagonal((x, y, z, 1.0))


def new_obj(name, bm, material, world, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    COL.objects.link(ob)
    if material is not None:
        ob.data.materials.append(material)
    ob.matrix_world = world
    return ob


def bevel(ob, width, segments=4, angle=None):
    mod = ob.modifiers.new("bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE" if angle else "NONE"
    if angle:
        mod.angle_limit = math.radians(angle)
    try_set(mod, "harden_normals", True)
    return ob


def box(name, size, material, world, bev=0.0, segs=4, smooth=True):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    ob = new_obj(name, bm, material, world, smooth=smooth and bev > 0)
    if bev > 0:
        bevel(ob, min(bev, min(size) * 0.49), segs)
    return ob


def cyl(name, r, h, material, world, segs=48, bev=0.0, r2=None, caps=True):
    """Cylinder along local Z, centred on its origin."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=segs, radius1=r, radius2=r if r2 is None else r2, depth=h)
    ob = new_obj(name, bm, material, world)
    if bev > 0:
        bevel(ob, bev, 3, angle=40)
    else:
        mod = ob.modifiers.new("smooth", "WEIGHTED_NORMAL") if False else None
    return ob


def sphere(name, r, material, world, u=40, v=20):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=r)
    return new_obj(name, bm, material, world)


def capsule(name, r, p0, p1, material, base=Matrix.Identity(4)):
    """Capsule from p0 to p1 (local to `base`)."""
    p0, p1 = Vector(p0), Vector(p1)
    d = p1 - p0
    L = d.length
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=16, radius=r)
    for v in bm.verts:
        v.co.z += L / 2 if v.co.z >= -1e-6 else -L / 2
    rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
    return new_obj(name, bm, material, base @ T((p0 + p1) / 2) @ rot)


def torus(name, R_, r, material, world, major=64, minor=16, arc=1.0):
    bm = bmesh.new()
    rings = []
    n = major if arc >= 1.0 else major + 1
    for i in range(n):
        a = 2 * math.pi * arc * i / major
        ring = []
        for j in range(minor):
            b = 2 * math.pi * j / minor
            x = (R_ + r * math.cos(b)) * math.cos(a)
            y = (R_ + r * math.cos(b)) * math.sin(a)
            z = r * math.sin(b)
            ring.append(bm.verts.new((x, y, z)))
        rings.append(ring)
    for i in range(len(rings) - (0 if arc >= 1.0 else 1)):
        a, b_ = rings[i], rings[(i + 1) % len(rings)]
        for j in range(minor):
            bm.faces.new((a[j], b_[j], b_[(j + 1) % minor], a[(j + 1) % minor]))
    return new_obj(name, bm, material, world)


def plane(name, w, h, material, world, facing="-Y"):
    """Quad centred on origin. facing -Y: lies in XZ, UV upright when seen from -Y. facing +Z: lies in XY."""
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new("UVMap")
    if facing == "-Y":
        pts = [(-w / 2, 0, -h / 2), (w / 2, 0, -h / 2), (w / 2, 0, h / 2), (-w / 2, 0, h / 2)]
    else:
        pts = [(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)]
    vs = [bm.verts.new(p) for p in pts]
    f = bm.faces.new(vs)
    for loop, (u, v) in zip(f.loops, [(0, 0), (1, 0), (1, 1), (0, 1)]):
        loop[uv].uv = (u, v)
    return new_obj(name, bm, material, world, smooth=False)


def disc(name, r, material, world, segs=64):
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, cap_ends=True, segments=segs, radius=r)
    return new_obj(name, bm, material, world, smooth=False)


FONT = {}


def font(key):
    paths = {
        "mono": "geist-mono/600SemiBold/GeistMono_600SemiBold.ttf",
        "mono-bold": "geist-mono/800ExtraBold/GeistMono_800ExtraBold.ttf",
        "sans": "geist/600SemiBold/Geist_600SemiBold.ttf",
        "sans-bold": "geist/800ExtraBold/Geist_800ExtraBold.ttf",
    }
    if key not in FONT:
        FONT[key] = bpy.data.fonts.load(os.path.join(FONTS, paths[key]))
    return FONT[key]


def text(name, body, size, material, world, face="sans", extrude=0.0, align="CENTER", spacing=1.0):
    cu = bpy.data.curves.new(name, "FONT")
    cu.body = body
    cu.font = font(face)
    cu.size = size
    cu.extrude = extrude
    cu.align_x = align
    cu.align_y = "CENTER"
    cu.space_character = spacing
    ob = bpy.data.objects.new(name, cu)
    COL.objects.link(ob)
    ob.data.materials.append(material)
    ob.matrix_world = world
    return ob


# ---------------------------------------------------------------- palette
C = {
    "A": "#D97757", "B": "#6A9BCC", "C": "#7FB069", "D": "#C58AF9", "E": "#E3B341", "teal": "#4FB3BF", "pink": "#E07A9E",
}
M_char = mat("charcoal", "#2B2E33", rough=0.45)
M_char2 = mat("charcoal2", "#202226", rough=0.5)
M_bezel = mat("bezel", "#17191C", rough=0.32, coat=0.4)
M_steel = mat("steel", "#A7AAB0", rough=0.3, metal=0.85)
M_desk = mat("desktop", "#EDE8E0", rough=0.42)
M_desk_edge = mat("desk_edge", "#C9B79C", rough=0.5)
M_wall = mat("wall", "#D9D0C3", rough=0.8)
M_wall_in = mat("wall_in", "#CFC4B5", rough=0.85)
M_cap = mat("cap", "#2B2E33", rough=0.7)
M_skirt = mat("skirt", "#3A3D44", rough=0.6)
M_rug = mat("rug", "#2D3035", rough=0.95)
M_rug_edge = mat("rug_edge", "#3A3E45", rough=0.95)
M_screed = mat("screed", "#E4DDD2", rough=0.9)
M_base = mat("base", "#1D1F23", rough=0.7)
M_wood = wood_mat()
M_concrete = hatch_mat("concrete", "#6F7075", "#4A4B50", scale=1.6)
M_face = mat("face", "#121417", rough=0.18, coat=1.0)
M_eye = emissive("eye", "#F4F1EA", 6.0)
M_eye_green = emissive("eye_green", "#9BE3B4", 7.0)
M_soil = mat("soil", "#3A2C22", rough=1.0)
M_pot = mat("pot", "#C8795A", rough=0.7)
M_pot2 = mat("pot2", "#E6E0D6", rough=0.5)
M_leaf = [mat("leaf1", "#4E8A4A", rough=0.55, coat=0.3), mat("leaf2", "#5F9D55", rough=0.55, coat=0.3), mat("leaf3", "#3E7442", rough=0.55, coat=0.3)]
M_label = mat("label", "#D8D6D2", rough=0.6)
M_label_dim = mat("label_dim", "#8E9197", rough=0.6)

VINYL = {k: mat("vinyl_" + k, v, rough=0.32, coat=0.6) for k, v in C.items()}


def tint(hex_, t):
    h = hex_.lstrip("#")
    c = [int(h[i:i + 2], 16) for i in (0, 2, 4)]
    c = [round(x + (255 - x) * t) for x in c]
    return "#%02X%02X%02X" % tuple(c)


LIGHTS = {k: emissive("glow_" + k, tint(v, 0.2), 3.2) for k, v in C.items()}
M_success = emissive("glow_success", "#6FCB93", 3.0)

# ---------------------------------------------------------------- the slab (floor block with a visible cross-section)
X0, X1, Y0, Y1 = -8.25, 7.85, -4.65, 4.7
W, D = X1 - X0, Y1 - Y0
CX, CY = (X0 + X1) / 2, (Y0 + Y1) / 2
box("floor_wood", (W, D, 0.14), M_wood, T(CX, CY, -0.07), bev=0.02, segs=3)
box("screed", (W - 0.02, D - 0.02, 0.2), M_screed, T(CX, CY, -0.24), bev=0.01, segs=2)
box("concrete", (W - 0.02, D - 0.02, 1.0), M_concrete, T(CX, CY, -0.84), bev=0.01, segs=2)
box("base", (W - 0.3, D - 0.3, 0.2), M_base, T(CX, CY, -1.44), bev=0.04, segs=3)

# conduits cut through the section (front face y=Y0 and right face x=X1)
conduit_cols = [mat("conduit_o", "#D97757", rough=0.4), mat("conduit_t", "#4FB3BF", rough=0.4), mat("conduit_d", "#2B2E33", rough=0.5)]
M_hole = mat("conduit_hole", "#141518", rough=0.9)
for i, (x, z, r, ci) in enumerate([(-6.2, -0.8, 0.16, 0), (-5.75, -0.86, 0.1, 1), (-1.3, -0.72, 0.13, 2), (2.9, -0.9, 0.17, 0), (3.35, -0.78, 0.1, 2), (6.9, -0.84, 0.12, 1)]):
    cyl(f"conduit_f{i}", r, 0.06, conduit_cols[ci], T(x, Y0 + 0.01, z) @ R(x=90), bev=0.012)
    cyl(f"conduit_fh{i}", r * 0.62, 0.062, M_hole, T(x, Y0 + 0.008, z) @ R(x=90))
for i, (y, z, r, ci) in enumerate([(-3.4, -0.82, 0.15, 2), (-2.95, -0.9, 0.09, 0), (1.2, -0.76, 0.14, 1), (3.7, -0.86, 0.11, 0)]):
    cyl(f"conduit_r{i}", r, 0.06, conduit_cols[ci], T(X1 - 0.01, y, z) @ R(y=90), bev=0.012)
    cyl(f"conduit_rh{i}", r * 0.62, 0.062, M_hole, T(X1 - 0.008, y, z) @ R(y=90))

# ---------------------------------------------------------------- walls (back + left, cut at the top)
WALL_H, WT = 3.1, 0.3
BW_Y = Y1 - WT / 2  # back wall centre line
LW_X = X0 + WT / 2
WIN = (1.6, 6.6, 1.05, 2.6)  # window x0,x1,z0,z1 in the back wall


def wall_piece(name, x0, x1, y0, y1, z0, z1):
    box(name, (x1 - x0, y1 - y0, z1 - z0), M_wall, T((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2), bev=0.012, segs=2)


wall_piece("wall_b1", X0, WIN[0], Y1 - WT, Y1, 0, WALL_H)
wall_piece("wall_b2", WIN[1], X1, Y1 - WT, Y1, 0, WALL_H)
wall_piece("wall_b3", WIN[0], WIN[1], Y1 - WT, Y1, 0, WIN[2])
wall_piece("wall_b4", WIN[0], WIN[1], Y1 - WT, Y1, WIN[3], WALL_H)
wall_piece("wall_l", X0, X0 + WT, Y0, Y1 - WT, 0, WALL_H)
# cut caps: the poche line on top of every cut wall
box("cap_b", (W, WT + 0.02, 0.05), M_cap, T(CX, BW_Y, WALL_H + 0.025), bev=0.01, segs=2)
box("cap_l", (WT + 0.02, D - WT, 0.05), M_cap, T(LW_X, (Y0 + Y1 - WT) / 2, WALL_H + 0.025), bev=0.01, segs=2)
box("cap_l_end", (WT + 0.02, 0.05, WALL_H), M_cap, T(LW_X, Y0 - 0.0, WALL_H / 2), bev=0.005, segs=1)
# skirting
box("skirt_b", (W - WT, 0.04, 0.14), M_skirt, T(CX + WT / 2, Y1 - WT - 0.02, 0.07))
box("skirt_l", (0.04, D - WT, 0.14), M_skirt, T(X0 + WT + 0.02, (Y0 + Y1 - WT) / 2, 0.07))

# window: frame, mullion, painted dusk backdrop
M_frame = mat("win_frame", "#2B2E33", rough=0.4)
wx, wz = (WIN[0] + WIN[1]) / 2, (WIN[2] + WIN[3]) / 2
ww, wh = WIN[1] - WIN[0], WIN[3] - WIN[2]
sky = gradient_emit("sky", "#1C2437", "#8A5A4A", 1.0, z0=-wh / 2, z1=wh / 2)
plane("sky", ww, wh, sky, T(wx, Y1 - 0.06, wz))
for i in range(9):  # distant harbour lights on the backdrop
    lx = WIN[0] + 0.3 + i * (ww - 0.6) / 8 + random.uniform(-0.15, 0.15)
    box(f"harbour_{i}", (random.uniform(0.25, 0.6), 0.01, random.uniform(0.12, 0.5)), mat("skyline", "#1A1D26", rough=1), T(lx, Y1 - 0.07, WIN[2] + 0.06))
for i in range(14):
    lx = WIN[0] + 0.2 + random.random() * (ww - 0.4)
    sphere(f"light_{i}", 0.018, emissive("citylight", "#F2C487", 6.0), T(lx, Y1 - 0.08, WIN[2] + 0.1 + random.random() * 0.35), u=8, v=6)
fr = 0.08
box("win_top", (ww + 2 * fr, 0.12, fr), M_frame, T(wx, Y1 - WT - 0.01, WIN[3] + fr / 2 - 0.02))
box("win_bot", (ww + 2 * fr, 0.22, fr), M_frame, T(wx, Y1 - WT - 0.05, WIN[2] - fr / 2 + 0.02))
box("win_l", (fr, 0.12, wh), M_frame, T(WIN[0] + fr / 2 - 0.02, Y1 - WT - 0.01, wz))
box("win_r", (fr, 0.12, wh), M_frame, T(WIN[1] - fr / 2 + 0.02, Y1 - WT - 0.01, wz))
box("win_m", (0.05, 0.08, wh), M_frame, T(wx, Y1 - WT + 0.02, wz))
box("win_m2", (ww, 0.08, 0.04), M_frame, T(wx, Y1 - WT + 0.02, WIN[2] + wh * 0.62))
# reveal (inner faces of the window opening)
box("win_rev_b", (ww, WT, 0.02), M_wall_in, T(wx, BW_Y, WIN[2] + 0.01))

# ---------------------------------------------------------------- workflow board on the back wall
BOARD = (-4.1, 2.05, 5.2, 1.6)  # centre x, centre z, width, height
bx, bz, bw, bh = BOARD
by = Y1 - WT - 0.03
box("board", (bw, 0.05, bh), mat("board", "#23252A", rough=0.6), T(bx, by, bz), bev=0.02, segs=2)
box("board_frame", (bw + 0.1, 0.03, bh + 0.1), mat("board_frame", "#3A3D44", rough=0.5), T(bx, by + 0.02, bz), bev=0.02, segs=2)
M_board_text = emissive("board_text", "#C9CBCF", 1.0)
text("board_build", "01  BUILD", 0.17, M_board_text, T(bx - bw / 2 + 0.3, by - 0.03, bz + bh / 2 - 0.22) @ R(x=90), face="mono", align="LEFT")
text("board_verify", "02  VERIFY", 0.17, M_board_text, T(bx + 0.2, by - 0.03, bz + bh / 2 - 0.22) @ R(x=90), face="mono", align="LEFT")
box("board_div", (0.02, 0.02, bh - 0.3), mat("board_div", "#4F5156"), T(bx, by - 0.03, bz - 0.05))
notes = [(-2.25, "A", 0.18), (-1.6, "B", 0.05), (-0.95, "E", 0.3), (0.55, "C", 0.12), (1.2, "D", 0.2), (1.85, None, 0.0)]
for i, (nx, k, lift) in enumerate(notes):
    ncol = mat("note_" + (k or "q"), C[k] if k else "#4F5156", rough=0.8)
    box(f"note_{i}", (0.5, 0.02, 0.5), ncol, T(bx + nx, by - 0.035, bz - 0.2 + lift * 0.3) @ R(y=random.uniform(-6, 6)))
    if k == "E":
        ck = T(bx + nx, by - 0.05, bz - 0.2 + lift * 0.3)
        ink = mat("note_ink", "#1E2A20")
        box("note_ck1", (0.05, 0.01, 0.13), ink, ck @ T(-0.07, 0, -0.02) @ R(y=-45), bev=0.01)
        box("note_ck2", (0.05, 0.01, 0.26), ink, ck @ T(0.04, 0, 0.03) @ R(y=35), bev=0.01)
    elif k:
        text(f"note_t{i}", k, 0.26, mat("note_ink2", "#1B1B19"), T(bx + nx, by - 0.05, bz - 0.2 + lift * 0.3) @ R(x=90), face="sans-bold")
# progress bar under the board
box("board_prog_bg", (bw - 0.6, 0.02, 0.06), mat("prog_bg", "#3A3D44"), T(bx, by - 0.035, bz - bh / 2 + 0.2))
box("board_prog", ((bw - 0.6) * 0.42, 0.02, 0.06), emissive("prog", "#D97757", 1.6), T(bx - (bw - 0.6) * 0.29, by - 0.045, bz - bh / 2 + 0.2))

# ---------------------------------------------------------------- lights shaped like UI (screen glow)
EXTRA_LIGHTS = []


def area_light(name, color, power, size, world, size_y=None):
    ld = bpy.data.lights.new(name, "AREA")
    ld.color = hexc(color)[:3]
    ld.energy = power
    if size_y:
        ld.shape = "RECTANGLE"
        ld.size = size
        ld.size_y = size_y
    else:
        ld.size = size
    try_set(ld, "use_shadow_jitter", True)
    ob = bpy.data.objects.new(name, ld)
    COL.objects.link(ob)
    ob.matrix_world = world
    return ob


def point_light(name, color, power, radius, loc):
    ld = bpy.data.lights.new(name, "POINT")
    ld.color = hexc(color)[:3]
    ld.energy = power
    ld.shadow_soft_size = radius
    ob = bpy.data.objects.new(name, ld)
    COL.objects.link(ob)
    ob.matrix_world = T(loc)
    return ob


# ---------------------------------------------------------------- furniture
TILT = -12.0  # monitors lean back so the elevated camera sees them square-on
ANCHORS = {}


def stool(name, base):
    cyl(name + "_seat", 0.34, 0.1, M_char, base @ T(0, 0, 0.47), bev=0.04)
    cyl(name + "_post", 0.045, 0.34, M_steel, base @ T(0, 0, 0.26))
    cyl(name + "_hub", 0.08, 0.06, M_char, base @ T(0, 0, 0.08), bev=0.02)
    for i in range(5):
        a = i * 72 + 18
        box(name + f"_leg{i}", (0.07, 0.34, 0.05), M_char, base @ R(z=a) @ T(0, 0.18, 0.07), bev=0.02, segs=2)
        sphere(name + f"_wheel{i}", 0.04, M_char2, base @ R(z=a) @ T(0, 0.34, 0.04), u=12, v=8)


def desk(k, dx, dy, screen, state, kb_x=-0.18):
    base = T(dx, dy, 0)
    box(k + "_top", (2.4, 1.15, 0.07), M_desk, base @ T(0, 0, 0.785), bev=0.03, segs=3)
    box(k + "_lip", (2.36, 1.11, 0.02), M_desk_edge, base @ T(0, 0, 0.745), bev=0.005, segs=1)
    for sx in (-1.1, 1.1):
        box(k + f"_side{sx}", (0.08, 1.02, 0.74), M_char, base @ T(sx, 0, 0.37), bev=0.02, segs=2)
    box(k + "_modesty", (2.12, 0.04, 0.42), M_char, base @ T(0, 0.46, 0.52), bev=0.01, segs=1)
    # monitor: base, neck, tilted panel. pivot = top of the neck
    box(k + "_mbase", (0.56, 0.34, 0.035), M_bezel, base @ T(0, 0.26, 0.838), bev=0.015, segs=2)
    box(k + "_neck", (0.09, 0.07, 0.42), M_steel, base @ T(0, 0.32, 1.03), bev=0.02, segs=2)
    piv = base @ T(0, 0.26, 1.2) @ R(x=TILT)
    box(k + "_bezel", (1.86, 0.09, 1.2), M_bezel, piv @ T(0, 0.0, 0.42), bev=0.05, segs=3)
    box(k + "_back", (1.1, 0.12, 0.7), M_bezel, piv @ T(0, 0.08, 0.42), bev=0.05, segs=3)
    sw, sh = 1.72, 1.075
    if screen:
        scr = plane(k + "_screen", sw, sh, screen_mat(k + "_screen", os.path.join(BUILD, "tex", screen + ".png")), piv @ T(0, -0.047, 0.44))
    else:  # switched-off monitor: dark glass
        scr = plane(k + "_screen", sw, sh, mat("screen_off", "#0B0C0E", rough=0.12, coat=1.0), piv @ T(0, -0.047, 0.44))
    led = {"run": M_success, "done": M_success, "boot": LIGHTS["D"], "off": emissive("led_amber", "#E3B341", 3.0)}[state]
    sphere(k + "_led", 0.011, led, piv @ T(0.78, -0.047, 0.44 - sh / 2 - 0.035), u=10, v=6)
    ANCHORS[k + "_screen"] = [tuple(piv @ Vector((x, -0.047, 0.44 + y))) for x, y in ((-sw / 2, -sh / 2), (sw / 2, -sh / 2), (sw / 2, sh / 2), (-sw / 2, sh / 2))]
    # keyboard (key caps via a brick texture) + mouse
    kb = base @ T(kb_x, -0.3, 0.84)
    box(k + "_kb", (0.92, 0.3, 0.035), M_char, kb, bev=0.012, segs=2)
    keys = brick_mat("keys", "#3E4148", "#3A3D44", "#1E2024", 0.06, 0.06, 0.012, rough=0.5)
    plane(k + "_keys", 0.86, 0.24, keys, kb @ T(0, 0, 0.019), facing="+Z")
    bm_m = bmesh.new()
    bmesh.ops.create_uvsphere(bm_m, u_segments=24, v_segments=12, radius=1.0)
    for v in bm_m.verts:
        v.co = Vector((v.co.x * 0.06, v.co.y * 0.1, max(v.co.z, -0.2) * 0.035))
    new_obj(k + "_mouse", bm_m, M_char, base @ T(kb_x + 0.68, -0.28, 0.83) @ R(z=-8))
    return base, piv, screen


def mug(name, col, world):
    m = mat("mug_" + col, col, rough=0.35, coat=0.5)
    cyl(name, 0.085, 0.19, m, world @ T(0, 0, 0.095), bev=0.015)
    cyl(name + "_coffee", 0.07, 0.01, mat("coffee", "#2A1A12", rough=0.2), world @ T(0, 0, 0.18))
    torus(name + "_h", 0.055, 0.016, m, world @ T(0.09, 0, 0.1) @ R(x=90), major=24, minor=8)


def plant_fiddle(name, world, h=1.6, pot_r=0.34, pot_mat=None, leaves=16):
    pm = pot_mat or M_pot
    cyl(name + "_pot", pot_r, pot_r * 1.7, pm, world @ T(0, 0, pot_r * 0.85), r2=pot_r * 0.82, bev=0.03)
    cyl(name + "_rim", pot_r * 1.04, 0.06, pm, world @ T(0, 0, pot_r * 1.7 - 0.03), bev=0.02)
    cyl(name + "_soil", pot_r * 0.92, 0.02, M_soil, world @ T(0, 0, pot_r * 1.7 - 0.04))
    top = pot_r * 1.7
    cyl(name + "_stem", 0.03, h, mat("stem", "#5B4636"), world @ T(0, 0, top + h / 2))
    rnd = random.Random(hash(name) & 0xFFFF)
    for i in range(leaves):
        t = i / leaves
        z = top + h * (0.3 + 0.72 * t)
        yaw = i * 137.5 + rnd.uniform(-12, 12)
        pitch = 35 + 30 * (1 - t) + rnd.uniform(-8, 8)
        size = 0.27 * (1.15 - 0.45 * t)
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=10, radius=1.0)
        for v in bm.verts:
            v.co = Vector((v.co.x * size * 0.62, (v.co.y + 1.0) * size, v.co.z * 0.035 + (v.co.y + 1) ** 2 * -0.03))
        new_obj(f"{name}_leaf{i}", bm, M_leaf[i % 3], world @ T(0, 0, z) @ R(z=yaw) @ R(x=pitch))


def plant_bush(name, world, pot_r=0.4, pot_mat=None, blobs=9, spread=0.5, h=0.9):
    pm = pot_mat or M_pot2
    cyl(name + "_pot", pot_r, pot_r * 1.4, pm, world @ T(0, 0, pot_r * 0.7), r2=pot_r * 0.9, bev=0.04)
    cyl(name + "_soil", pot_r * 0.9, 0.02, M_soil, world @ T(0, 0, pot_r * 1.4 - 0.02))
    rnd = random.Random(hash(name) & 0xFFFF)
    for i in range(blobs):
        a = rnd.uniform(0, 2 * math.pi)
        rr = rnd.uniform(0, spread)
        z = pot_r * 1.4 + rnd.uniform(0.2, h)
        sphere(f"{name}_b{i}", rnd.uniform(0.22, 0.36), M_leaf[i % 3], world @ T(math.cos(a) * rr, math.sin(a) * rr, z), u=24, v=12)


def plant_snake(name, world, pot_r=0.26):
    cyl(name + "_pot", pot_r, 0.42, mat("pot_dark", "#3A3D44", rough=0.5), world @ T(0, 0, 0.21), r2=pot_r * 0.85, bev=0.03)
    cyl(name + "_soil", pot_r * 0.9, 0.02, M_soil, world @ T(0, 0, 0.41))
    rnd = random.Random(hash(name) & 0xFFFF)
    for i in range(9):
        hh = rnd.uniform(0.55, 1.0)
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=4, radius1=0.07, radius2=0.005, depth=hh)
        for v in bm.verts:
            v.co.y *= 0.25
        a = i * 40 + rnd.uniform(-10, 10)
        new_obj(f"{name}_blade{i}", bm, M_leaf[i % 3], world @ T(math.cos(math.radians(a)) * 0.1, math.sin(math.radians(a)) * 0.1, 0.4 + hh / 2) @ R(z=a) @ R(x=rnd.uniform(-12, 12)), smooth=False)


# ---------------------------------------------------------------- the agents (chunky vinyl bots)
def agent(k, base, pose="type", material=None, eyes="dot", antenna=None):
    """base: floor point under the agent, local +Y = the way it faces."""
    vm = material or VINYL[k]
    seat = 0.52
    body_c = seat + 0.33
    lean = Matrix.Identity(4)
    if pose == "relax":
        lean = T(0, 0, seat) @ R(x=-16) @ T(0, 0, -seat)
    if pose == "stand":
        body_c = 0.86
        capsule(k + "_legL", 0.1, (-0.15, 0, 0.1), (-0.15, 0, 0.5), vm, base)
        capsule(k + "_legR", 0.1, (0.15, 0, 0.1), (0.15, 0, 0.5), vm, base)
    else:
        capsule(k + "_legL", 0.1, (-0.15, 0.02, seat + 0.1), (-0.16, 0.36, seat + 0.04), vm, base)
        capsule(k + "_legR", 0.1, (0.15, 0.02, seat + 0.1), (0.16, 0.36, seat + 0.04), vm, base)
        capsule(k + "_shinL", 0.085, (-0.16, 0.38, seat + 0.02), (-0.16, 0.44, seat - 0.24), vm, base)
        capsule(k + "_shinR", 0.085, (0.16, 0.38, seat + 0.02), (0.16, 0.44, seat - 0.24), vm, base)
    B = base @ lean
    box(k + "_body", (0.64, 0.5, 0.6), vm, B @ T(0, 0, body_c), bev=0.2, segs=5)
    head_c = body_c + 0.3 + 0.34
    box(k + "_neck", (0.2, 0.2, 0.1), M_char, B @ T(0, 0, body_c + 0.32), bev=0.04)
    box(k + "_head", (0.84, 0.7, 0.62), vm, B @ T(0, 0, head_c), bev=0.24, segs=6)
    box(k + "_face", (0.64, 0.08, 0.4), M_face, B @ T(0, 0.33, head_c - 0.02), bev=0.1, segs=4)
    if eyes == "dot":
        for ex in (-0.14, 0.14):
            capsule(k + f"_eye{ex}", 0.035, (ex, 0.375, head_c - 0.04), (ex, 0.375, head_c + 0.04), M_eye, B)
    elif eyes == "happy":
        for ex in (-0.14, 0.14):
            torus(k + f"_eye{ex}", 0.06, 0.018, M_eye_green, B @ T(ex, 0.372, head_c - 0.03) @ R(x=90), major=24, minor=8, arc=0.5)
    # ear bolts
    for ex in (-0.44, 0.44):
        cyl(k + f"_ear{ex}", 0.09, 0.06, M_char, B @ T(ex, 0, head_c) @ R(y=90), bev=0.015)
    # antenna with a status light
    cyl(k + "_ant", 0.018, 0.22, M_char, B @ T(0.0, -0.08, head_c + 0.31 + 0.11))
    sphere(k + "_ant_tip", 0.06, antenna or LIGHTS[k], B @ T(0.0, -0.08, head_c + 0.31 + 0.24), u=20, v=10)
    # jersey letter on the back
    text(k + "_letter", k, 0.3, mat("letter", "#FBF8F2", rough=0.4), B @ T(0, -0.256, body_c + 0.02) @ R(x=90), face="sans-bold")
    # arms
    sh_z = body_c + 0.14
    if pose == "type":
        for s in (-1, 1):
            capsule(k + f"_arm{s}", 0.075, (0.36 * s, 0.05, sh_z), (0.24 * s, 0.62, 0.92), vm, B)
            sphere(k + f"_hand{s}", 0.085, vm, B @ T(0.23 * s, 0.66, 0.9), u=16, v=8)
    elif pose == "review":
        capsule(k + "_armL", 0.075, (-0.36, 0.05, sh_z), (-0.24, 0.62, 0.92), vm, B)
        sphere(k + "_handL", 0.085, vm, B @ T(-0.23, 0.66, 0.9), u=16, v=8)
        # right arm up, holding a magnifier against the screen
        hand = Vector((0.42, 0.62, 1.62))
        capsule(k + "_armR", 0.075, (0.36, 0.05, sh_z), tuple(hand), vm, B)
        sphere(k + "_handR", 0.085, vm, B @ T(hand), u=16, v=8)
        mg = B @ T(hand + Vector((0.02, 0.05, 0.2))) @ R(x=80)
        torus(k + "_lens_ring", 0.2, 0.038, M_char, mg, major=40, minor=12)
        lens = mat("lens", "#D6E8F7", rough=0.04, coat=1.0, emit="#9DC0E3", emit_strength=0.06)
        principled(lens).inputs["Alpha"].default_value = 0.28
        try_set(lens, "surface_render_method", "BLENDED")
        disc(k + "_lens", 0.19, lens, mg)
        capsule(k + "_lens_handle", 0.035, tuple(hand + Vector((0.02, 0.01, 0.02))), tuple(hand + Vector((0.0, -0.03, -0.16))), M_char, B)
    elif pose == "relax":
        for s in (-1, 1):
            elbow = Vector((0.58 * s, -0.08, head_c + 0.12))
            capsule(k + f"_upper{s}", 0.075, (0.36 * s, 0.0, sh_z), tuple(elbow), vm, B)
            capsule(k + f"_fore{s}", 0.07, tuple(elbow), (0.26 * s, -0.36, head_c + 0.2), vm, B)
            sphere(k + f"_hand{s}", 0.08, vm, B @ T(0.24 * s, -0.37, head_c + 0.18), u=16, v=8)
    elif pose == "stand":
        for s in (-1, 1):
            capsule(k + f"_arm{s}", 0.075, (0.37 * s, 0.0, sh_z), (0.46 * s, 0.1, sh_z - 0.4), vm, B)
            sphere(k + f"_hand{s}", 0.085, vm, B @ T(0.47 * s, 0.12, sh_z - 0.44), u=16, v=8)
    ANCHORS[k + "_head"] = tuple(B @ Vector((0, 0, head_c + 0.62)))
    return head_c


# ---------------------------------------------------------------- the floor plan
FRONT_Y, BACK_Y = -1.55, 2.35
DESKS = {
    # key: (x, y, screen texture, monitor state, pod)
    "A": (-5.15, FRONT_Y, "A", "run", "build"),
    "B": (-2.35, FRONT_Y, "B", "run", "build"),
    "E": (-3.75, BACK_Y, "E", "done", "build"),
    "C": (2.35, FRONT_Y, "C", "run", "verify"),
    "D": (5.15, FRONT_Y, "D", "boot", "verify"),
    "F": (3.75, BACK_Y, None, "off", "verify"),
}

# pod rugs + floor lettering
for pod, x0, x1, label, idx in (("build", -6.75, -0.75, "BUILD", "01"), ("verify", 0.75, 6.75, "VERIFY", "02")):
    rx, ry = (x0 + x1) / 2, -0.45
    rw, rd = x1 - x0, 6.6
    box(f"rug_{pod}", (rw, rd, 0.03), M_rug, T(rx, ry, 0.015), bev=0.012, segs=2)
    box(f"rug_{pod}_in", (rw - 0.3, rd - 0.3, 0.006), M_rug_edge, T(rx, ry, 0.031))
    box(f"rug_{pod}_in2", (rw - 0.34, rd - 0.34, 0.006), M_rug, T(rx, ry, 0.033))
    fy = ry - rd / 2 + 0.52
    text(f"rug_{pod}_idx", idx, 0.36, M_label_dim, T(x0 + 0.42, fy, 0.04), face="mono", align="LEFT")
    text(f"rug_{pod}_name", label, 0.36, M_label, T(x0 + 1.12, fy, 0.04), face="sans-bold", align="LEFT", spacing=1.18)
    ANCHORS["pod_" + pod] = tuple(Vector((x0 + 0.42, fy - 0.1, 0.05)))

for k, (dx, dy, scr, state, pod) in DESKS.items():
    base, piv, _ = desk(k, dx, dy, scr, state, kb_x=-0.36 if k in "ABC" else -0.18)
    # the glow of each lit screen onto its agent and desk
    if scr:
        glow = {"A": "#C9D6CF", "B": "#C8CDD8", "C": "#C9D3CC", "D": "#C58AF9", "E": "#8FD4AC"}[k]
        area_light(k + "_glow", glow, 22 if k != "D" else 30, 1.6, piv @ T(0, -0.25, 0.44) @ R(x=90), size_y=1.0)

# A: writing code
agent("A", T(-5.15 - 0.5, FRONT_Y - 1.08, 0) @ R(z=-10), pose="type")
stool("A_stool", T(-5.15 - 0.5, FRONT_Y - 1.08, 0))
mug("A_mug", "#4FB3BF", T(-5.15 + 0.92, FRONT_Y + 0.05, 0.82))
# B: reviewing with a magnifier
agent("B", T(-2.35 - 0.5, FRONT_Y - 1.08, 0) @ R(z=-10), pose="review")
stool("B_stool", T(-2.35 - 0.5, FRONT_Y - 1.08, 0))
for i, (px, py, a) in enumerate(((0.75, 0.05, 8), (0.82, 0.1, -5), (0.7, 0.0, 20))):
    box(f"B_paper{i}", (0.42, 0.56, 0.006), mat("paper", "#F4F1EA", rough=0.8), T(-2.35 + px, FRONT_Y + py, 0.823 + i * 0.007) @ R(z=a))
# C: running tests
agent("C", T(2.35 - 0.5, FRONT_Y - 1.08, 0) @ R(z=-10), pose="type")
stool("C_stool", T(2.35 - 0.5, FRONT_Y - 1.08, 0))
# right of the keyboard (like A's): on the left it sat right behind C's antenna and read as a pink bow on its head
mug("C_mug", "#E07A9E", T(2.35 + 0.92, FRONT_Y + 0.05, 0.82))
# E: finished, stool spun round to face the room, arms behind the head
e_base = T(-3.75 - 0.1, BACK_Y - 1.12, 0) @ R(z=160)
stool("E_stool", e_base)
agent("E", e_base, pose="relax", eyes="happy", antenna=M_success)
mug("E_mug", "#E3B341", T(-3.75 + 0.9, BACK_Y - 0.1, 0.82))
# F: empty desk, stool pushed out, a dashed ring where the next agent will appear
stool("F_stool", T(3.75 - 0.95, BACK_Y - 1.05, 0) @ R(z=-25))
# D: materialising in a spawn beam
d_base = T(5.15 - 0.1, FRONT_Y - 1.3, 0) @ R(z=195)  # beam (r 0.7) clears the desk front edge at FRONT_Y - 0.575
stool("D_stool", T(5.15 + 0.75, FRONT_Y - 0.85, 0) @ R(z=30))
agent("D", d_base, pose="stand", material=holo_mat("holo", C["D"]))
dx_, dy_ = 5.05, FRONT_Y - 1.3
torus("D_ring", 0.72, 0.035, emissive("ring", "#D9B3FF", 8.0), T(dx_, dy_, 0.045))
torus("D_ring2", 0.9, 0.012, emissive("ring2", "#C58AF9", 4.0), T(dx_, dy_, 0.04))
disc("D_pool", 1.25, radial_mat("pool", "#C58AF9", 2.5, power=2.2), T(dx_, dy_, 0.038))
cyl("D_beam", 0.7, 3.2, fade_mat("beam", "#C58AF9", 0.0, 3.2, 0.32, 0.0, strength=2.5, bands=0.0), T(dx_, dy_, 1.6), caps=False, segs=64)
cyl("D_beam_in", 0.5, 2.6, fade_mat("beam_in", "#E6CCFF", 0.0, 2.6, 0.18, 0.0, strength=3.0, bands=14.0), T(dx_, dy_, 1.3), caps=False, segs=64)
rnd = random.Random(3)
for i in range(22):
    a = rnd.uniform(0, 2 * math.pi)
    r = rnd.uniform(0.2, 0.75)
    z = rnd.uniform(0.2, 2.8)
    sphere(f"D_spark{i}", rnd.uniform(0.012, 0.03), emissive("spark", "#F1E2FF", 10.0), T(dx_ + math.cos(a) * r, dy_ + math.sin(a) * r, z), u=8, v=6)
point_light("D_light", "#C58AF9", 260, 0.6, (dx_, dy_, 0.9))

# ---------------------------------------------------------------- props: coffee corner, plants, divider planter
# coffee counter against the left wall
cx0, cy0 = X0 + WT + 0.5, 2.85
box("counter", (1.0, 2.6, 0.9), mat("counter", "#E9E4DC", rough=0.5), T(cx0, cy0, 0.45), bev=0.03, segs=2)
box("counter_top", (1.06, 2.66, 0.06), mat("counter_top", "#3A3D44", rough=0.35), T(cx0, cy0, 0.93), bev=0.02, segs=2)
for i in range(3):
    box(f"counter_door{i}", (0.02, 0.8, 0.7), mat("counter_door", "#DCD5CA", rough=0.5), T(cx0 + 0.505, cy0 - 0.85 + i * 0.85, 0.45), bev=0.008)
    box(f"counter_knob{i}", (0.03, 0.12, 0.03), M_steel, T(cx0 + 0.525, cy0 - 0.85 + i * 0.85 + 0.3, 0.7))
# espresso machine
cm = T(cx0 - 0.02, cy0 + 0.5, 0.96)
box("cm_body", (0.62, 0.62, 0.78), mat("cm_body", "#2B2E33", rough=0.3, coat=0.5), cm @ T(0, 0, 0.39), bev=0.07, segs=4)
box("cm_top", (0.64, 0.64, 0.04), M_steel, cm @ T(0, 0, 0.8), bev=0.015)
box("cm_recess", (0.05, 0.42, 0.34), mat("cm_recess", "#15171A", rough=0.5), cm @ T(0.3, 0, 0.3), bev=0.02)
cyl("cm_group", 0.08, 0.08, M_steel, cm @ T(0.36, 0, 0.44), bev=0.015)
box("cm_tray", (0.2, 0.44, 0.04), M_steel, cm @ T(0.4, 0, 0.04), bev=0.01)
cyl("cm_btn", 0.045, 0.03, emissive("cm_btn", "#D97757", 3.0), cm @ T(0.315, -0.18, 0.64) @ R(y=90))
cyl("cm_btn2", 0.035, 0.03, emissive("cm_btn2", "#7FD6A2", 2.0), cm @ T(0.315, -0.04, 0.64) @ R(y=90))
cyl("cm_hopper", 0.16, 0.26, mat("hopper", "#6B4A35", rough=0.2, coat=1.0), cm @ T(-0.1, 0.05, 0.95), bev=0.02)
mug("cm_cup", "#F4F1EA", cm @ T(0.4, 0.0, 0.06) @ S(0.8))
for i, col in enumerate(("#4FB3BF", "#E07A9E", "#D97757")):
    mug(f"counter_mug{i}", col, T(cx0 + 0.15, cy0 - 0.3 - i * 0.26, 0.96))
plant_bush("counter_plant", T(cx0 - 0.05, cy0 - 1.05, 0.96), pot_r=0.2, blobs=5, spread=0.14, h=0.3)
# wall clock above the counter (faces +X, into the room)
clk = T(X0 + WT + 0.02, cy0 - 0.2, 2.35) @ R(y=90)
cyl("clock", 0.34, 0.06, mat("clock", "#F4F1EA", rough=0.4), clk, bev=0.02)
torus("clock_rim", 0.34, 0.035, M_char, clk, major=48, minor=10)
box("clock_h", (0.035, 0.18, 0.02), M_char, clk @ T(0, 0, -0.04) @ R(z=-60) @ T(0, 0.08, 0))
box("clock_m", (0.025, 0.26, 0.02), mat("clock_m", "#D97757"), clk @ T(0, 0, -0.05) @ R(z=40) @ T(0, 0.12, 0))
# shelf with books on the left wall, nearer the front
shelf = T(X0 + WT + 0.2, -1.2, 2.0)
box("shelf", (0.4, 2.0, 0.06), mat("shelf", "#3A3D44"), shelf, bev=0.01)
bx0 = -0.85
for i, (col, hh, ww) in enumerate((("#D97757", 0.42, 0.1), ("#6A9BCC", 0.38, 0.12), ("#E9E4DC", 0.46, 0.09), ("#7FB069", 0.34, 0.11), ("#2B2E33", 0.4, 0.13), ("#E3B341", 0.36, 0.1))):
    box(f"book{i}", (0.3, ww, hh), mat("book_" + col, col, rough=0.6), shelf @ T(0, bx0 + ww / 2, 0.03 + hh / 2), bev=0.01)
    bx0 += ww + 0.012
box("book_lean", (0.3, 0.1, 0.4), mat("book_#C58AF9", "#C58AF9", rough=0.6), shelf @ T(0, bx0 + 0.12, 0.03 + 0.19) @ R(x=-18))
plant_bush("shelf_plant", shelf @ T(0, 0.65, 0.03), pot_r=0.13, blobs=4, spread=0.08, h=0.16, pot_mat=M_pot)

# plants
plant_fiddle("plant_front_left", T(-7.35, -3.8, 0), h=2.0, pot_r=0.4, leaves=24, pot_mat=M_pot2)
plant_fiddle("plant_back_right", T(7.1, 3.75, 0), h=1.9, pot_r=0.38, leaves=20)
plant_snake("plant_front_right", T(7.2, -3.95, 0))
plant_fiddle("plant_back_mid", T(0.0, 3.8, 0), h=1.2, pot_r=0.28, leaves=12, pot_mat=M_pot2)
# divider planter between the two pods
box("planter", (0.7, 4.2, 0.5), mat("planter", "#E6E0D6", rough=0.5), T(0, 0.3, 0.25), bev=0.04, segs=3)
box("planter_soil", (0.6, 4.1, 0.02), M_soil, T(0, 0.3, 0.5))
rnd = random.Random(11)
for i in range(16):
    r_ = rnd.uniform(0.13, 0.27)
    sphere(f"planter_b{i}", r_, M_leaf[i % 3], T(rnd.uniform(-0.17, 0.17), -1.55 + i * 0.255 + rnd.uniform(-0.06, 0.06), 0.5 + r_ * 0.7 + rnd.uniform(0, 0.08)), u=20, v=10)
for j, py in enumerate((-1.2, 0.5, 1.9)):
    bm_rng = random.Random(40 + j)
    for i in range(7):
        hh = bm_rng.uniform(0.45, 0.8)
        bm = bmesh.new()
        bmesh.ops.create_cone(bm, cap_ends=True, segments=4, radius1=0.055, radius2=0.004, depth=hh)
        for v in bm.verts:
            v.co.y *= 0.25
        a = i * 51 + bm_rng.uniform(-10, 10)
        new_obj(f"planter_blade{j}_{i}", bm, M_leaf[(i + j) % 3], T(math.cos(math.radians(a)) * 0.07, py + math.sin(math.radians(a)) * 0.07, 0.5 + hh / 2) @ R(z=a) @ R(x=bm_rng.uniform(-14, 14)), smooth=False)

# neon project sign on the back wall
neon = emissive("neon", "#F08A66", 4.0)
text("neon_sign", "harbor", 0.5, neon, T(0.05, Y1 - WT - 0.04, 2.55) @ R(x=90), face="sans", extrude=0.012)
box("neon_plate", (2.0, 0.03, 0.72), mat("neon_plate", "#23252A", rough=0.5), T(0.05, Y1 - WT - 0.015, 2.57), bev=0.02, segs=2)
point_light("neon_glow", "#F08A66", 60, 0.4, (0.05, Y1 - WT - 0.5, 2.55))

# ---------------------------------------------------------------- world, lights, render settings
world = bpy.data.worlds.new("void")
scene.world = world
try_set(world, "use_nodes", True)
bg = next(n for n in world.node_tree.nodes if n.type == "BACKGROUND")
bg.inputs["Color"].default_value = hexc("#2A2F3A")
bg.inputs["Strength"].default_value = 0.55

key = area_light("key", "#FFF1E2", 5200, 9.0, Matrix.Identity(4))
key.matrix_world = (T(-9, -11, 15) @ (Vector((0, 0, 0)) - Vector((-9, -11, 15))).to_track_quat("-Z", "Y").to_matrix().to_4x4())
fill = area_light("fill", "#DCE6FF", 1400, 10.0, Matrix.Identity(4))
fill.matrix_world = (T(15, -6, 7) @ (Vector((0, 0, 1)) - Vector((15, -6, 7))).to_track_quat("-Z", "Y").to_matrix().to_4x4())
rim = area_light("rim", "#FFE2CC", 2600, 8.0, Matrix.Identity(4))
rim.matrix_world = (T(6, 13, 11) @ (Vector((0, 0, 0)) - Vector((6, 13, 11))).to_track_quat("-Z", "Y").to_matrix().to_4x4())
front = area_light("front", "#FFF4EA", 1100, 12.0, Matrix.Identity(4))  # low front fill for the slab's cut faces
front.matrix_world = (T(6, -16, 1.5) @ (Vector((1, 0, -0.6)) - Vector((6, -16, 1.5))).to_track_quat("-Z", "Y").to_matrix().to_4x4())

scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = 1600
scene.render.resolution_y = 1000
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
try_set(scene.render, "filter_size", 1.0)
ee = scene.eevee
try_set(ee, "taa_render_samples", 24 if QUICK else 160)
try_set(ee, "use_raytracing", True)
try_set(ee, "use_shadows", True)
try_set(ee, "shadow_ray_count", 3)
try_set(ee, "shadow_step_count", 8)
try_set(ee, "use_bokeh_jittered", True)
try_set(ee, "bokeh_max_size", 120)
try_set(ee, "fast_gi_method", "GLOBAL_ILLUMINATION")
try_set(ee, "use_fast_gi", True)
try:
    ee.ray_tracing_options.resolution_scale = "1"
except Exception as e:
    print("skip rt options", e)
scene.view_settings.view_transform = "Standard"
try_set(scene.view_settings, "look", "None")
scene.view_settings.exposure = 0.0
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"


# ---------------------------------------------------------------- cameras
def look_cam(name, loc, target, lens, fstop, focus, shift=(0.0, 0.0)):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.sensor_width = 36
    cd.sensor_fit = "HORIZONTAL"
    cd.shift_x, cd.shift_y = shift
    cd.clip_start = 0.1
    cd.clip_end = 200
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = fstop
    cd.dof.aperture_blades = 0
    cam = bpy.data.objects.new(name, cd)
    COL.objects.link(cam)
    loc, target = Vector(loc), Vector(target)
    cam.matrix_world = T(loc) @ (target - loc).to_track_quat("-Z", "Y").to_matrix().to_4x4()
    cd.dof.focus_distance = (Vector(focus) - loc).length
    return cam


def orbit(target, dist, az, el):
    a, e = math.radians(az), math.radians(el)
    t = Vector(target)
    return tuple(t + Vector((math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e))) * dist)


ov_target = (0.2, 0.3, 0.2)
ov_cam = look_cam("cam_overview", orbit(ov_target, 36.0, 24, 37), ov_target, 50, 0.09, (-0.2, -0.9, 0.9))
# fit the block into the frame: bounds of slab + walls, target box in pixels
FIT_PTS = [Vector((x, y, z)) for x in (X0, X1) for y in (Y0, Y1) for z in (-1.54, 0)] + [Vector((x, y, WALL_H + 0.05)) for x in (X0, X1) for y in (Y0, Y1)]
FIT = dict(x0=205, x1=1515, y0=112, y1=900)


def fit(cam, target, az, el, box_):
    d = 36.0
    for _ in range(6):
        cam.matrix_world = T(orbit(target, d, az, el)) @ (Vector(target) - Vector(orbit(target, d, az, el))).to_track_quat("-Z", "Y").to_matrix().to_4x4()
        bpy.context.view_layer.update()
        pts = [world_to_camera_view(scene, cam, p) for p in FIT_PTS]
        xs = [p.x * 1600 for p in pts]
        ys = [(1 - p.y) * 1000 for p in pts]
        w = max(xs) - min(xs)
        h = max(ys) - min(ys)
        d *= max(w / (box_["x1"] - box_["x0"]), h / (box_["y1"] - box_["y0"]))
        cam.data.shift_x += ((min(xs) + max(xs)) / 2 - (box_["x0"] + box_["x1"]) / 2) / 1600
        cam.data.shift_y -= ((min(ys) + max(ys)) / 2 - (box_["y0"] + box_["y1"]) / 2) / 1600
    print("fit", round(d, 2), [round(min(xs)), round(max(xs)), round(min(ys)), round(max(ys))])
    return d


ov_dist = fit(ov_cam, ov_target, 24, 37, FIT)
ov_cam.data.dof.focus_distance = (Vector((-0.2, -0.9, 0.9)) - ov_cam.matrix_world.translation).length

# closeup: square-ish onto A's screen, from over A's right shoulder
sc = ANCHORS["A_screen"]
s_center = sum((Vector(p) for p in sc), Vector()) / 4
s_normal = (Vector(sc[1]) - Vector(sc[0])).cross(Vector(sc[3]) - Vector(sc[0])).normalized()  # points toward the viewer
cu_loc = s_center + s_normal * 4.3 + Vector((0.45, 0.0, 1.1))  # high enough that A's head clears the last diff line and the status bar
cu_cam = look_cam("cam_closeup", tuple(cu_loc), tuple(s_center), 50, 0.45, tuple(s_center), shift=(0.165, -0.01))


def project(cam, p):
    co = world_to_camera_view(scene, cam, Vector(p))
    return [round(co.x * 1600, 1), round((1 - co.y) * 1000, 1), round(co.z, 3)]


ANCHORS["F_head"] = (3.65, BACK_Y - 1.1, 1.75)
ANCHORS["slab_bottom"] = [(x, y, -1.54) for x, y in ((X0, Y0), (X1, Y0), (X1, Y1), (X0, Y1))]
labels = {}
for shot, cam in (("overview", ov_cam), ("closeup", cu_cam)):
    labels[shot] = {}
    for k, v in ANCHORS.items():
        if isinstance(v, list):
            labels[shot][k] = [project(cam, p) for p in v]
        else:
            labels[shot][k] = project(cam, v)
with open(os.path.join(BUILD, "labels.json"), "w") as f:
    json.dump(labels, f, indent=1)

for shot, cam in (("overview", ov_cam), ("closeup", cu_cam)):
    if shot not in SHOTS:
        continue
    scene.camera = cam
    scene.render.filepath = os.path.join(BUILD, f"{shot}_raw.png")
    bpy.ops.render.render(write_still=True)
    print("rendered", shot)

