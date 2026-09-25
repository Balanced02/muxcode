# Shared helpers for the Night shift real-time assets (city.py, room.py, desk.py, agent.py). Blender 5.2, run headless.
#
# Conventions every stage follows, because the app relies on them (see README.md and assets/manifest.json):
#   - Blender space is metres, Z up. The glTF exporter turns it into three.js space (Y up): (x, y, z) -> (x, z, -y).
#   - Lightmapped meshes carry two UV sets: TEXCOORD_0 is a metre-scaled box projection (free for detail textures),
#     TEXCOORD_1 is the lightmap atlas. The Screen mesh alone has a 0..1 TEXCOORD_0.
#   - No texture is ever written into a GLB. Under the renderer CSP (connect-src 'self') three's GLTFLoader fetch()es
#     the blob: URL it makes for an embedded image, which is blocked, and the texture is dropped with only a
#     console.error. So every PNG is a separate file that the app binds by name, and the GLBs hold geometry and factors.
#   - PNGs are written by write_png below, not by Blender: the pixel values must be exactly what we computed (no view
#     transform, no colour management), and the files should be as small as zlib gets them.
import json
import math
import os
import struct
import zlib

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
ASSETS = os.environ.get("NSRT_ASSETS") or os.path.join(
    REPO, "apps", "desktop", "src", "renderer", "src", "components", "session", "agents", "office", "assets")
# Intermediate files (.blend snapshots, raw EXRs) go to the gitignored exports tree, never next to the sources.
WORK = os.environ.get("NSRT_WORK") or os.path.join(REPO, "designs", "exports", "agents-view", "night-shift-realtime")
os.makedirs(ASSETS, exist_ok=True)
os.makedirs(WORK, exist_ok=True)

# Low sample counts for a quick look while iterating (NSRT_FAST=1); the committed assets use the full counts.
FAST = os.environ.get("NSRT_FAST") == "1"


def log(*parts):
    print("NSRT:", *parts, flush=True)


# ---------------------------------------------------------------------------------------------- colour


def srgb(hexstr, a=1.0):
    """#RRGGBB -> linear RGBA, the way Blender and three both expect colour factors."""
    h = hexstr.lstrip("#")
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return (*lin, a)


def mix(c1, c2, t):
    return tuple(a * (1 - t) + b * t for a, b in zip(c1, c2))


def linear_to_srgb8(x):
    x = np.clip(x, 0.0, 1.0)
    y = np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)
    return np.clip(np.round(y * 255.0), 0, 255).astype(np.uint8)


# ---------------------------------------------------------------------------------------------- PNG


def _filter_rows(img, bpp):
    """Adaptive PNG filtering (the libpng heuristic: per row, the filter with the smallest sum of |signed bytes|)."""
    h = img.shape[0]
    raw = img.reshape(h, -1).astype(np.int16)
    up = np.vstack([np.zeros((1, raw.shape[1]), np.int16), raw[:-1]])
    left = np.hstack([np.zeros((h, bpp), np.int16), raw[:, :-bpp]])
    upleft = np.hstack([np.zeros((h, bpp), np.int16), up[:, :-bpp]])
    p = left + up - upleft
    pa, pb, pc = np.abs(p - left), np.abs(p - up), np.abs(p - upleft)
    paeth = np.where((pa <= pb) & (pa <= pc), left, np.where(pb <= pc, up, upleft))
    cands = [raw, raw - left, raw - up, raw - ((left + up) >> 1), raw - paeth]
    cands = [(c & 0xFF).astype(np.uint8) for c in cands]
    cost = np.stack([np.abs(c.astype(np.int8).astype(np.int16)).sum(axis=1) for c in cands])
    best = cost.argmin(axis=0)
    out = bytearray()
    for y in range(h):
        out.append(int(best[y]))
        out += cands[best[y]][y].tobytes()
    return bytes(out)


def write_png(path, pixels):
    """pixels: uint8 (H, W) or (H, W, C) with C in 1..4, first row = TOP of the image."""
    a = np.ascontiguousarray(pixels, dtype=np.uint8)
    if a.ndim == 2:
        a = a[:, :, None]
    h, w, c = a.shape
    color_type = {1: 0, 2: 4, 3: 2, 4: 6}[c]

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, color_type, 0, 0, 0)
    idat = zlib.compress(_filter_rows(a, c), 9)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b""))
    log("wrote", os.path.relpath(path, REPO), f"{w}x{h}", f"{os.path.getsize(path) / 1024:.0f} KB")


def image_to_array(img):
    """A Blender float image -> float32 (H, W, 4), first row = TOP (Blender stores bottom row first)."""
    w, h = img.size
    px = np.empty(w * h * 4, np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(h, w, 4)[::-1].copy()


def dilate(rgb, mask, rounds=8):
    """Push colours from covered texels into empty ones, so bilinear filtering and mips never pull in black.

    Cycles' bake margin already extends each island by a few pixels; this fills the rest of the atlas too, which
    matters for the smaller mip levels."""
    rgb = rgb.copy()
    m = mask.copy()
    for _ in range(rounds):
        if m.all():
            break
        acc = np.zeros_like(rgb)
        cnt = np.zeros(m.shape, np.float32)
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
            sm = np.roll(np.roll(m, dy, 0), dx, 1)
            sr = np.roll(np.roll(rgb, dy, 0), dx, 1)
            acc += sr * sm[..., None]
            cnt += sm
        fill = (~m) & (cnt > 0)
        rgb[fill] = acc[fill] / cnt[fill][:, None]
        m = m | fill
    return rgb


# ---------------------------------------------------------------------------------------------- scene


def reset_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for coll in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.images,
                 bpy.data.actions, bpy.data.armatures):
        for block in list(coll):
            coll.remove(block)
    scene = bpy.context.scene
    scene.render.fps = 24
    return scene


def use_gpu_cycles(scene, samples):
    """Cycles on the Metal GPU when there is one (the Macs this runs on), else the CPU."""
    scene.render.engine = "CYCLES"
    prefs = bpy.context.preferences.addons["cycles"].preferences
    try:
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        gpus = [d for d in prefs.devices if d.type == "METAL"]
        for d in prefs.devices:
            d.use = d.type == "METAL"
        scene.cycles.device = "GPU" if gpus else "CPU"
    except Exception:  # not a Mac, or no Metal: the CPU gets there too, slower
        scene.cycles.device = "CPU"
    scene.cycles.samples = max(16, samples // 8) if FAST else samples
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.cycles.glossy_bounces = 2
    scene.cycles.sample_clamp_indirect = 4.0
    log("cycles on", scene.cycles.device, "samples", scene.cycles.samples)


def link(obj, collection=None):
    (collection or bpy.context.scene.collection).objects.link(obj)
    return obj


MATS = {}


def mat(name, base=(0.05, 0.05, 0.05, 1), rough=0.5, metal=0.0, coat=0.0, spec=0.5, emit=None, emit_strength=0.0):
    """A Principled material. Names are the contract the app binds lightmaps and tints by (manifest.json)."""
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    # Single-sided (glTF doubleSided false): every mesh here is closed or faces the one side it is seen from, and the
    # exporter writes doubleSided true unless culling is on.
    m.use_backface_culling = True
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


def emission_only(name, color, strength):
    """An emitter for bake-time lighting only (never exported)."""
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


# ---------------------------------------------------------------------------------------------- geometry


def T(x, y, z):
    return Matrix.Translation((x, y, z))


def Rz(a):
    return Matrix.Rotation(a, 4, "Z")


def Rx(a):
    return Matrix.Rotation(a, 4, "X")


def _obj(name, me, matrix, material):
    o = link(bpy.data.objects.new(name, me))
    o.matrix_world = matrix
    if material is not None:
        o.data.materials.append(material)
    return o


def box(name, size, matrix, material, bevel=0.0, segments=2):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    bm.to_mesh(me)
    bm.free()
    o = _obj(name, me, matrix, material)
    if bevel:
        mod = o.modifiers.new("bevel", "BEVEL")
        mod.width = bevel
        mod.segments = segments
        mod.limit_method = "ANGLE"
        for p in me.polygons:
            p.use_smooth = True
        o.modifiers.new("wn", "WEIGHTED_NORMAL").keep_sharp = True
    return o


def cyl(name, r, depth, matrix, material, verts=24, smooth=True):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=verts, radius1=r, radius2=r, depth=depth)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = smooth and len(p.vertices) == 4
    return _obj(name, me, matrix, material)


def torus(name, R, r, matrix, material, segs=48, rings=10):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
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
    return _obj(name, me, matrix, material)


def capsule_mesh(name, r, length, sx=1.0, sy=1.0, u=20, v=12):
    """A capsule along Z centred on the origin (a sphere split at its equator and pulled apart by `length`)."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=u, v_segments=v, radius=r)
    for vert in bm.verts:
        z = vert.co.z + (length / 2 if vert.co.z > 1e-6 else (-length / 2 if vert.co.z < -1e-6 else 0))
        vert.co = Vector((vert.co.x * sx, vert.co.y * sy, z))
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    return me


def frame_from(p1, p2, side=Vector((1, 0, 0))):
    """A rotation whose Z axis runs from p1 to p2, with X kept as close to `side` as it can be."""
    z = (p2 - p1)
    if z.length < 1e-6:
        z = Vector((0, 0, 1))
    z.normalize()
    x = side - z * side.dot(z)
    if x.length < 1e-4:
        x = Vector((0, 1, 0)) - z * z.y
    x.normalize()
    y = z.cross(x)
    return Matrix((x, y, z)).transposed().to_4x4()


def capsule(name, S, p1, p2, r, material, sx=1.0, sy=1.0, u=20, v=12):
    p1, p2 = Vector(p1), Vector(p2)
    me = capsule_mesh(name, r, (p2 - p1).length, sx, sy, u, v)
    return _obj(name, me, S @ Matrix.Translation((p1 + p2) / 2) @ frame_from(p1, p2), material)


def ball(name, S, p, r, material, scale=(1, 1, 1), u=20, v=12):
    me = capsule_mesh(name, r, 0.0, u=u, v=v)
    return _obj(name, me, S @ Matrix.Translation(p) @ Matrix.Diagonal((*scale, 1)), material)


def plane(name, w, h, matrix, material):
    """A w x h quad in its XY plane, facing +Z, with a 0..1 UV set ((0,0) at the -X -Y corner)."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([(-w / 2, -h / 2, 0), (w / 2, -h / 2, 0), (w / 2, h / 2, 0), (-w / 2, h / 2, 0)], [], [(0, 1, 2, 3)])
    uv = me.uv_layers.new(name="UVMap").data
    for i, c in enumerate([(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv[i].uv = c
    return _obj(name, me, matrix, material)


# ---------------------------------------------------------------------------------------------- mesh finishing


def realize(o):
    """Apply modifiers into the mesh data (the bake and the lightmap unwrap must see the final geometry)."""
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    old = o.data
    o.modifiers.clear()
    o.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    me.name = o.name  # the GLB's mesh names follow the node names (no ".001" left over from the swap)
    return o


def merge(name, objs, origin=Matrix.Identity(4), parent=None):
    """Join `objs` into one object named `name` whose transform is `origin`. Materials stay as separate slots."""
    for o in objs:
        realize(o)
    inv = origin.inverted()
    for o in objs:
        o.data.transform(inv @ o.matrix_world)
        o.matrix_world = Matrix.Identity(4)
    keep = objs[0]
    if len(objs) > 1:
        with bpy.context.temp_override(active_object=keep, selected_editable_objects=objs, selected_objects=objs):
            bpy.ops.object.join()
    keep.name = name
    keep.data.name = name
    parent_to(keep, parent, origin)
    return keep


def parent_to(o, parent, world):
    """Parent `o` with a clean local transform (identity parent-inverse), so the GLB node carries exactly its offset."""
    o.parent = parent
    o.matrix_parent_inverse = Matrix.Identity(4)
    o.matrix_basis = (parent.matrix_world.inverted() @ world) if parent is not None else world


def box_uv0(o, scale=1.0):
    """TEXCOORD_0: a metre-scaled planar projection chosen per face by its dominant normal axis."""
    me = o.data
    uv = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
    mw = o.matrix_world
    for p in me.polygons:
        n = p.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        for li in p.loop_indices:
            co = mw @ me.vertices[me.loops[li].vertex_index].co
            if ax == 2:
                uv.data[li].uv = (co.x * scale, co.y * scale)
            elif ax == 0:
                uv.data[li].uv = (co.y * scale, co.z * scale)
            else:
                uv.data[li].uv = (co.x * scale, co.z * scale)


def lightmap_uvs(objs, res, margin_px=6, weights=None):
    """TEXCOORD_1: one shared lightmap atlas for all `objs` (smart project, then a joint pack).

    `weights` scales an object's islands before packing, by object name: {"ceiling": 0.5} gives the ceiling half the
    texel density of everything else. It is dark and far away, and the floor is where the light pools are."""
    for o in objs:
        me = o.data
        box_uv0(o)
        lm = me.uv_layers.get("Lightmap") or me.uv_layers.new(name="Lightmap")
        me.uv_layers.active = lm
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(55), island_margin=0.0, area_weight=0.0, correct_aspect=True,
                             scale_to_bounds=False)
    # Smart project fills UV space per object, which would hand a 6 mm wire as many texels as the floor. Rescale every
    # island to its 3D area first, so the pack below gives the whole atlas one texel density.
    bpy.ops.uv.average_islands_scale()
    bpy.ops.object.mode_set(mode="OBJECT")
    for o in objs:
        w = (weights or {}).get(o.name)
        if w:
            for d in o.data.uv_layers["Lightmap"].data:
                d.uv = d.uv * w
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.select_all(action="SELECT")
    bpy.ops.uv.pack_islands(rotate=True, margin_method="FRACTION", margin=margin_px / res)
    bpy.ops.object.mode_set(mode="OBJECT")
    for o in objs:
        o.data.uv_layers.active = o.data.uv_layers["UVMap"]
        o.data.uv_layers["UVMap"].active_render = True


# ---------------------------------------------------------------------------------------------- baking


def bake(objs, res, kind="DIFFUSE", passes=("DIRECT", "INDIRECT"), uv_layer="Lightmap", margin=8):
    """Bake `objs` into one float atlas and return it as (H, W, 4) float32, top row first. Alpha is 1 on every texel the
    bake wrote (the islands plus Cycles' margin) and 0 elsewhere, so it doubles as the coverage mask.

    Every material on `objs` gets a temporary, unlinked Image Texture node pointing at the atlas and made active:
    that is how Cycles picks the bake target. The nodes are removed afterwards so nothing of the bake is exported."""
    scene = bpy.context.scene
    img = bpy.data.images.new(f"bake_{kind}", res, res, alpha=True, float_buffer=True)
    img.generated_color = (0, 0, 0, 0)
    added = []
    for m in {s.material for o in objs for s in o.material_slots if s.material}:
        n = m.node_tree.nodes.new("ShaderNodeTexImage")
        n.image = img
        m.node_tree.nodes.active = n
        added.append((m, n))
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    scene.render.bake.margin = margin
    scene.render.bake.margin_type = "EXTEND"
    bpy.ops.object.bake(type=kind, pass_filter=set(passes), uv_layer=uv_layer, margin=margin, margin_type="EXTEND",
                        use_clear=True, target="IMAGE_TEXTURES")
    arr = image_to_array(img)
    for m, n in added:
        m.node_tree.nodes.remove(n)
    bpy.data.images.remove(img)
    return arr


def save_lightmap(arr, mask, path, percentile=99.7, blur=True):
    """Encode a baked irradiance atlas as an 8-bit sRGB PNG and return the scale to put back at runtime.

    The PNG holds (value / peak) sRGB-encoded, peak being a high percentile so a few hot texels do not flatten the
    rest into the bottom codes. sRGB (not linear) because this scene is dark: the curve spends its codes on the darks.
    Returns `peak`: the runtime multiplier that turns the decoded texel back into Cycles' diffuse light value."""
    rgb = arr[..., :3]
    lit = rgb[mask]
    peak = float(np.percentile(lit.max(axis=1), percentile)) if lit.size else 1.0
    peak = max(peak, 1e-6)
    x = rgb / peak
    if blur:
        # A light 3x3 tent inside the islands only: it takes the last of the path-tracing grain off without
        # smearing light across island borders (texels outside the mask neither give nor take).
        k = np.array([1, 2, 1], np.float32)
        acc = np.zeros_like(x)
        wsum = np.zeros(mask.shape, np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                wgt = k[dy + 1] * k[dx + 1]
                m = np.roll(np.roll(mask, dy, 0), dx, 1) * wgt
                acc += np.roll(np.roll(x, dy, 0), dx, 1) * m[..., None]
                wsum += m
        x = np.where(mask[..., None], acc / np.maximum(wsum, 1e-6)[..., None], x)
    x = dilate(x, mask, rounds=16)
    write_png(path, linear_to_srgb8(x))
    return peak


# ---------------------------------------------------------------------------------------------- export


def strip_for_export():
    """Drop what must not reach a GLB: the bake's lights and cameras."""
    for o in list(bpy.data.objects):
        if o.type in {"LIGHT", "CAMERA"}:
            bpy.data.objects.remove(o, do_unlink=True)


def export_glb(path, vertex_colors=False):
    """GLB with geometry and PBR factors only: no images (see the header), no Draco, no KTX2, no extras.

    export_extras stays off so no custom property (anything a Blender add-on might attach) can carry a path or a name
    into the file; `asset.generator` is the only free text left, and it names the exporter. The agent has its own
    export call (agent.py): it needs skins and clips, and no UVs."""
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_image_format="NONE",
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_apply=True,
        export_yup=True,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
        export_draco_mesh_compression_enable=False,
        export_animations=False,
        export_skins=False,
        export_morph=False,
        # ACTIVE, not MATERIAL: MATERIAL writes the same attribute twice (COLOR_0 8-bit and COLOR_1 16-bit, Blender 5.2)
        export_vertex_color="ACTIVE" if vertex_colors else "NONE",
        export_all_vertex_colors=False,
    )
    log("wrote", os.path.relpath(path, REPO), f"{os.path.getsize(path) / 1024:.0f} KB")


def save_work_blend(name):
    """A .blend snapshot for inspection, in the gitignored exports tree (a .blend stores absolute paths)."""
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(WORK, name), compress=True)


def record(stage, **values):
    """Merge `values` into WORK/build-info.json, which build.mjs reads to write the manifest, plus `<stage>Fast`.

    The fast flag is how a fast build stays out of the repo: build.mjs lists every stage whose last run was fast in the
    manifest's `fastStages`, and the asset test fails while that field is there."""
    path = os.path.join(WORK, "build-info.json")
    info = json.load(open(path)) if os.path.exists(path) else {}
    info.update(values)
    info[f"{stage}Fast"] = FAST
    with open(path, "w") as f:
        json.dump(info, f, indent=1)
