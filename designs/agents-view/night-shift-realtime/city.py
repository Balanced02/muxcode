# Night shift, real time: the city beyond the glass, pre-rendered as a bokeh plate.
#   Blender --background --factory-startup --python city.py
# Writes assets/office-city.png. Depth of field is too expensive to run live, so the plate carries it: a procedural
# skyline shot through a lens focused half a metre away, so every light spreads into a disc. Cycles does the defocus
# with a real thin lens, so discs overlap and add up the way they do in a photograph.
#
# One trick. With the focus that close, every light past a few metres gets the same circle of confusion, and a
# skyline of identical discs looks stamped. So each light is placed along its own camera ray, at a depth picked for
# the disc size it should have: it still lands on its window in the image, but its blur varies from a small bead to
# a wide disc. Blur for a light at depth d is proportional to (1/s - 1/d), s the focus distance.
import math
import os
import random
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Vector

# No __pycache__ next to the sources: a .pyc embeds the absolute path of the file it came from, and a binary
# file is one the privacy check cannot read.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsrt  # noqa: E402

W, H = 2048, 768  # 8:3, horizon on the middle row (manifest: city.horizonV)
LENS = 35.0  # mm on a 36 mm sensor: 54 degrees across
EYE = 30.0  # the office is a few floors up: streets fall away below the horizon, towers rise above it
FOCUS = 0.5  # m
FSTOP = 3.4  # widest disc (a light at infinity) is about 2% of the plate width

scene = nsrt.reset_scene()
rnd = random.Random(11)
CAM = Vector((0, 0, EYE))
HALF_W = math.atan(18 / LENS)
HALF_H = math.atan(math.tan(HALF_W) * H / W)

# ---------------------------------------------------------------------------------------------- sky
world = bpy.data.worlds.new("city_sky")
world.use_nodes = True
nt = world.node_tree
bg = nt.nodes["Background"]
tc = nt.nodes.new("ShaderNodeTexCoord")
sep = nt.nodes.new("ShaderNodeSeparateXYZ")
nt.links.new(tc.outputs["Generated"], sep.inputs[0])
ramp = nt.nodes.new("ShaderNodeValToRGB")
# elevation of the view ray -> colour: a dim plum band of light pollution on the horizon under a navy-black sky
els = ramp.color_ramp.elements
els[0].position, els[0].color = 0.0, (0.0045, 0.0040, 0.0060, 1)
els[1].position, els[1].color = 1.0, (0.0010, 0.0013, 0.0024, 1)
for pos, c in ((0.20, (0.0200, 0.0140, 0.0200)), (0.34, (0.0100, 0.0095, 0.0165)), (0.60, (0.0035, 0.0042, 0.0080))):
    els.new(pos).color = (*c, 1)
mr = nt.nodes.new("ShaderNodeMapRange")
mr.inputs["From Min"].default_value = -0.15
mr.inputs["From Max"].default_value = 0.5
nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
nt.links.new(mr.outputs["Result"], ramp.inputs["Fac"])
nt.links.new(ramp.outputs["Color"], bg.inputs["Color"])
scene.world = world

# ---------------------------------------------------------------------------------------------- materials
M_BLDG = nsrt.mat("building", (0.010, 0.011, 0.016, 1), 0.9)
M_GROUND = nsrt.mat("ground", (0.008, 0.008, 0.010, 1), 0.7)
lights_bm = bmesh.new()
glow = lights_bm.faces.layers.float_color.new("glow")


def attr_emitter(name):
    """Emission from a per-face colour attribute: one material, thousands of differently coloured lights."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    for n in list(t.nodes):
        if n.type != "OUTPUT_MATERIAL":
            t.nodes.remove(n)
    a = t.nodes.new("ShaderNodeAttribute")
    a.attribute_type = "GEOMETRY"
    a.attribute_name = "glow"
    em = t.nodes.new("ShaderNodeEmission")
    t.links.new(a.outputs["Color"], em.inputs["Color"])
    t.links.new(em.outputs[0], t.nodes["Material Output"].inputs["Surface"])
    return m


WARM = (1.0, 0.70, 0.40)
NEUTRAL = (1.0, 0.90, 0.78)
COOL = (0.70, 0.82, 1.0)
PALE = (0.86, 0.90, 1.0)
SODIUM = (1.0, 0.50, 0.16)
BEACON = (1.0, 0.06, 0.04)


def blur_depth(frac):
    """Depth along the ray that gives a disc `frac` of the widest one (frac in (0, 1]; 1 means leave it at infinity)."""
    return math.inf if frac >= 0.999 else 1 / (1 / FOCUS - frac / FOCUS)


def disc_frac():
    r = rnd.random()
    if r < 0.45:
        return rnd.uniform(0.28, 0.55)
    if r < 0.85:
        return rnd.uniform(0.55, 0.85)
    return rnd.uniform(0.85, 1.0)


POINT = math.radians(0.05)  # every emitter is this wide in the image: a point, so its disc is purely the aperture


def light(at, color, flux, frac=None):
    """A point light that sits on `at` in the image, pulled toward the camera to the depth that gives it its blur.

    Emitters all subtend the same tiny angle, so `flux` is what the eye reads: a light spread into a wide disc comes
    out fainter than the same light kept to a small bead, as it would through a real lens."""
    ray = at - CAM
    dist = ray.length
    d = min(blur_depth(disc_frac() if frac is None else frac), dist)
    c = CAM + ray.normalized() * d
    s = 2 * d * math.tan(POINT / 2)
    f = -ray.normalized()
    right = Vector((0, 0, 1)).cross(f).normalized()
    up = f.cross(right).normalized()
    vs = [lights_bm.verts.new(c + right * sx * s / 2 + up * sz * s / 2) for sx, sz in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    face = lights_bm.faces.new(vs)
    face[glow] = (color[0] * flux, color[1] * flux, color[2] * flux, 1.0)


def in_frame(p, margin=0.04):
    v = p - CAM
    if v.y <= 1:
        return False
    return abs(math.atan2(v.x, v.y)) < HALF_W + margin and abs(math.atan2(v.z, math.hypot(v.x, v.y))) < HALF_H + margin


FLUX = float(os.environ.get("NSRT_CITY_FLUX", "30"))


def building(x, y, w, d, h, lit_scale=1.0):
    nsrt.box(f"bldg_{len(bpy.data.objects)}", (w, d, h), nsrt.T(x, y, h / 2), M_BLDG)
    floor_h, bay = 3.6, rnd.uniform(3.0, 4.6)
    lit = rnd.uniform(0.012, 0.045) * lit_scale
    palette = rnd.choice([(WARM, NEUTRAL, PALE), (NEUTRAL, PALE), (PALE, PALE, COOL), (COOL, PALE, NEUTRAL), (NEUTRAL, WARM, COOL)])
    side = -1 if x > 0 else 1
    faces = [(w, lambda u, z: Vector((x + u, y - d / 2 - 0.1, z))),
             (d, lambda u, z: Vector((x + side * (w / 2 + 0.1), y + u, z)))]
    for span, at in faces:
        cols = max(1, int(span / bay))
        for i in range(cols):
            u = -span / 2 + (i + 0.5) * span / cols
            for k in range(int(h / floor_h)):
                if rnd.random() > lit:
                    continue
                p = at(u, 2.0 + k * floor_h)
                if not in_frame(p):
                    continue
                s = rnd.choice([0.25, 0.4, 0.4, 0.6, 0.6, 1.0, 1.6, 3.0]) * rnd.uniform(0.7, 1.3)
                light(p, rnd.choice(palette), FLUX * s)


def elevation_height(dist, deg):
    return EYE + dist * math.tan(math.radians(deg))


# far skyline: towers whose tops sit between the horizon and near the top of the frame
for _ in range(60):
    y = rnd.uniform(500, 1600)
    x = rnd.uniform(-1.1, 1.1) * y * math.tan(HALF_W)
    building(x, y, rnd.uniform(40, 90), rnd.uniform(30, 60), elevation_height(y, rnd.uniform(0.3, 6.0)))
# mid-rise blocks, mostly below eye level, filling the lower half
for _ in range(45):
    y = rnd.uniform(180, 500)
    x = rnd.uniform(-1.1, 1.1) * y * math.tan(HALF_W)
    building(x, y, rnd.uniform(25, 60), rnd.uniform(20, 40), rnd.uniform(12, EYE + 12))
# low blocks close by, their roofs well below the window: lights down to the bottom edge of the plate
for _ in range(60):
    y = rnd.uniform(140, 300)
    x = rnd.uniform(-1.1, 1.1) * y * math.tan(HALF_W)
    building(x, y, rnd.uniform(15, 40), rnd.uniform(15, 30), rnd.uniform(8, EYE - 4), lit_scale=2.2)

# beacons on the tallest towers: small hard red points
tall = sorted([o for o in bpy.data.objects if o.name.startswith("bldg_")],
              key=lambda o: -(o.dimensions.z - EYE) / max(o.matrix_world.translation.y, 1))[:3]
for o in tall:
    top = o.matrix_world.translation + Vector((0, -o.dimensions.y / 2 - 0.2, o.dimensions.z / 2 + 1.5))
    light(top, BEACON, FLUX * 3, frac=0.2)

# streets below: rows of sodium lamps running away from the camera and across it
for sx in (-150, -40, 60, 170):
    for yy in range(170, 1300, 42):
        p = Vector((sx + rnd.uniform(-3, 3), yy, 7.5))
        if in_frame(p) and rnd.random() < 0.8:
            light(p, SODIUM, FLUX * rnd.uniform(0.8, 1.6))
for yy in (220, 330, 520, 800):
    for xx in range(-900, 900, 38):
        p = Vector((xx + rnd.uniform(-4, 4), yy, 7.5))
        if in_frame(p) and rnd.random() < 0.7:
            light(p, SODIUM, FLUX * rnd.uniform(0.5, 1.2))

me = bpy.data.meshes.new("city_lights")
lights_bm.to_mesh(me)
lights_bm.free()
lights_obj = nsrt.link(bpy.data.objects.new("city_lights", me))
lights_obj.data.materials.append(attr_emitter("city_lights"))
nsrt.box("ground", (6000, 6000, 1), nsrt.T(0, 2000, -0.5), M_GROUND)
nsrt.log("city lights", len(me.polygons))

# ---------------------------------------------------------------------------------------------- camera
cam_d = bpy.data.cameras.new("plate")
cam = nsrt.link(bpy.data.objects.new("plate", cam_d))
cam.matrix_world = nsrt.T(*CAM) @ nsrt.Rx(math.pi / 2)  # look down +Y with the horizon on the middle row
cam_d.sensor_fit = "HORIZONTAL"
cam_d.sensor_width = 36
cam_d.lens = LENS
cam_d.clip_start = 0.05
cam_d.clip_end = 8000
cam_d.dof.use_dof = True
cam_d.dof.focus_distance = FOCUS
cam_d.dof.aperture_fstop = FSTOP
cam_d.dof.aperture_blades = 0
scene.camera = cam

# ---------------------------------------------------------------------------------------------- render
r = scene.render
r.resolution_x, r.resolution_y, r.resolution_percentage = W, H, 100
nsrt.use_gpu_cycles(scene, 2048)
scene.cycles.use_denoising = True
scene.cycles.denoiser = "OPENIMAGEDENOISE"
scene.cycles.sample_clamp_direct = 0.0
scene.cycles.sample_clamp_indirect = 1.0
scene.cycles.max_bounces = 2
r.image_settings.file_format = "OPEN_EXR"
r.image_settings.color_depth = "16"
raw = os.path.join(nsrt.WORK, "city_raw.exr")
r.filepath = raw
bpy.ops.render.render(write_still=True)

# ---------------------------------------------------------------------------------------------- encode
img = bpy.data.images.load(raw)
lin = nsrt.image_to_array(img)[..., :3]
# Khronos PBR Neutral (the reference still's view transform): hues survive and only the hottest discs roll off.
# 0.7: seen through the room's haze the skyline must sit back behind the monitors (tuned against the reference still
# in a three.js render of the whole office); the app shows the plate as-is, unlit.
x = lin * float(os.environ.get("NSRT_CITY_EXPOSURE", "0.7"))
start, desat = 0.76, 0.15
mn = x.min(axis=2, keepdims=True)
x = x - np.where(mn < 0.08, mn - 6.25 * mn * mn, 0.04)
peak = x.max(axis=2, keepdims=True)
newpeak = 1 - (1 - start) ** 2 / (peak + (1 - start) - start)
g = 1 - 1 / (desat * (peak - newpeak) + 1)
rolled = x * (newpeak / np.maximum(peak, 1e-6)) * (1 - g) + newpeak * g
x = np.where(peak < start, x, rolled)
nsrt.write_png(os.path.join(nsrt.ASSETS, "office-city.png"), nsrt.linear_to_srgb8(x))
nsrt.record("city")
nsrt.log("city done")
