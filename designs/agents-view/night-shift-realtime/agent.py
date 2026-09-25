# Night shift, real time: the mannequin agent, rigged, with its poses as looping animation clips.
#   Blender --background --factory-startup --python agent.py
# Writes assets/office-agent.glb:
#   Agent       the armature; its origin goes on a desk's AgentSeat node (the floor under the seated pelvis, facing the
#               monitor). Rest pose = standing.
#   Body        one skinned mesh, every vertex bound to exactly one bone: the reference's figure is rigid capsules and
#               balls, so rigid weights keep its look and cost one draw call per agent
#   Collar      the ring at the neck, its own mesh on the neck bone, material Collar: the app tints it per agent
#   clips       typing, reading (leaning in, hand to chin), done (reclined, arms behind the head), standing (spawning).
#               Each is a 2 s seamless loop of small idle motion around its pose; with reduced motion the app holds
#               frame 0.
#
# The poses come from the reference still's hand-placed joints (designs/agents-view/night-shift/scene.py, POSES),
# re-solved on a proper skeleton: arms and legs by two-bone IK toward the reference's hand and foot positions, with its
# elbows and knees as pole targets, so hands land on the keyboard and feet on the floor whatever the bone lengths.
import math
import os
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

# No __pycache__ next to the sources: a .pyc embeds the absolute path of the file it came from, and a binary
# file is one the privacy check cannot read.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nsrt  # noqa: E402

scene = nsrt.reset_scene()
V = Vector

# ---------------------------------------------------------------------------------------------- skeleton (rest = standing)
# Agent space: the floor under the pelvis is the origin, the agent faces +Y. +X is the agent's right (so _R bones).
P = V((0, 0, 0.98))  # pelvis
C = V((0, 0, 1.30))  # chest
H = V((0, 0.01, 1.66))  # head centre
N = C + (H - C) * 0.62  # top of the neck
REST = {
    "S": V((0.19, 0, 1.39)), "E": V((0.23, 0, 1.10)), "W": V((0.25, 0.02, 0.82)),
    "Hp": V((0.10, 0, 0.95)), "K": V((0.11, 0.01, 0.51)), "F": V((0.12, -0.04, 0.045)),
}


def side(v, s):
    return V((v.x * s, v.y, v.z))


BONES = [  # name, head, tail, parent
    ("hips", P, P + V((0, 0, 0.1)), None),
    ("spine", P, C, "hips"),
    ("neck", C, N, "spine"),
    ("head", N, H + V((0, 0, 0.12)), "neck"),
]
for s, tag in ((1, "R"), (-1, "L")):
    S_, E_, W_ = side(REST["S"], s), side(REST["E"], s), side(REST["W"], s)
    Hp, K, F = side(REST["Hp"], s), side(REST["K"], s), side(REST["F"], s)
    BONES += [
        (f"clavicle_{tag}", C, S_, "spine"),
        (f"upperarm_{tag}", S_, E_, f"clavicle_{tag}"),
        (f"forearm_{tag}", E_, W_, f"upperarm_{tag}"),
        (f"hand_{tag}", W_, W_ + V((0, 0, -0.08)), f"forearm_{tag}"),
        (f"thigh_{tag}", Hp, K, "hips"),
        (f"shin_{tag}", K, F, f"thigh_{tag}"),
        (f"foot_{tag}", F, F + V((0, 0.13, 0)), f"shin_{tag}"),
    ]
PARENT = {b[0]: b[3] for b in BONES}

arm_data = bpy.data.armatures.new("AgentRig")
rig = nsrt.link(bpy.data.objects.new("Agent", arm_data))
bpy.ops.object.select_all(action="DESELECT")
rig.select_set(True)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
for name, head, tail, parent in BONES:
    eb = arm_data.edit_bones.new(name)
    eb.head, eb.tail = head, tail
    eb.roll = 0.0
    if parent:
        eb.parent = arm_data.edit_bones[parent]
        eb.use_connect = False
bpy.ops.object.mode_set(mode="OBJECT")
REST_M = {b.name: b.matrix_local.copy() for b in arm_data.bones}

# ---------------------------------------------------------------------------------------------- body (built in rest pose)
M_BODY = nsrt.mat("Body", (0.16, 0.165, 0.18, 1), 0.34, coat=0.6, spec=0.6)
M_COLLAR = nsrt.mat("Collar", (0.02, 0.02, 0.02, 1), 0.4, emit=(1, 1, 1, 1), emit_strength=1.0)
I4 = Matrix.Identity(4)
pieces = []


def part(o, bone):
    vg = o.vertex_groups.new(name=bone)
    vg.add(list(range(len(o.data.vertices))), 1.0, "REPLACE")
    pieces.append(o)


part(nsrt.capsule("torso", I4, P, C, 0.13, M_BODY, sx=1.28, sy=0.82, u=20, v=12), "spine")
part(nsrt.capsule("neck", I4, C + (H - C) * 0.3, C + (H - C) * 0.82, 0.058, M_BODY, u=14, v=8), "neck")
part(nsrt.ball("head", I4, H, 0.1, M_BODY, (0.95, 1.02, 1.17), u=20, v=14), "head")
for s, tag in ((1, "R"), (-1, "L")):
    S_, E_, W_ = side(REST["S"], s), side(REST["E"], s), side(REST["W"], s)
    Hp, K, F = side(REST["Hp"], s), side(REST["K"], s), side(REST["F"], s)
    part(nsrt.ball(f"shoulder_{tag}", I4, S_, 0.068, M_BODY, u=14, v=10), f"clavicle_{tag}")
    part(nsrt.capsule(f"upperarm_{tag}", I4, S_, E_, 0.05, M_BODY, u=14, v=8), f"upperarm_{tag}")
    part(nsrt.capsule(f"forearm_{tag}", I4, E_, W_, 0.042, M_BODY, u=14, v=8), f"forearm_{tag}")
    # the hand: flat across the palm (thin along Y at rest), long along the arm
    part(nsrt.ball(f"hand_{tag}", I4, W_ + V((0, 0, -0.02)), 0.045, M_BODY, (0.9, 0.7, 1.25), u=12, v=8), f"hand_{tag}")
    part(nsrt.capsule(f"thigh_{tag}", I4, Hp, K, 0.075, M_BODY, u=14, v=8), f"thigh_{tag}")
    part(nsrt.capsule(f"shin_{tag}", I4, K, F, 0.058, M_BODY, u=14, v=8), f"shin_{tag}")
    part(nsrt.capsule(f"foot_{tag}", I4, F, F + V((0, 0.13, -0.0)), 0.04, M_BODY, u=12, v=6), f"foot_{tag}")

body = nsrt.merge("Body", pieces)
body.parent = rig
mod = body.modifiers.new("rig", "ARMATURE")
mod.object = rig

# the collar: the ID you can read from behind, on the neck bone so it follows every pose
collar_at = C + (H - C).normalized() * 0.13
collar = nsrt.torus("Collar", 0.062, 0.011, Matrix.Translation(collar_at) @ nsrt.frame_from(C, H), M_COLLAR, segs=40, rings=8)
collar.parent = rig
collar.parent_type = "BONE"
collar.parent_bone = "neck"
bpy.context.view_layer.update()
collar.matrix_world = Matrix.Translation(collar_at) @ nsrt.frame_from(C, H)

# ---------------------------------------------------------------------------------------------- pose solving


def two_bone(root, target, pole, a, b):
    """Elbow (or knee) position for a chain of lengths a, b from `root` reaching for `target`, bending toward `pole`."""
    d = target - root
    dist = min(max(d.length, abs(a - b) + 1e-4), a + b - 1e-4)
    axis = d.normalized()
    along = (a * a - b * b + dist * dist) / (2 * dist)
    h = math.sqrt(max(a * a - along * along, 0.0))
    bend = (pole - root) - axis * (pole - root).dot(axis)
    bend = bend.normalized() if bend.length > 1e-6 else V((0, 1, 0))
    return root + axis * along + bend * h


def bone_len(name):
    return arm_data.bones[name].length


def solve(t):
    """Armature-space matrices for every bone, for a dict of joint targets `t` (agent space)."""
    posed = {}

    def rest_dir(name):
        return (REST_M[name].to_3x3() @ V((0, 1, 0))).normalized()

    def fk_head(name):
        parent = PARENT[name]
        if parent is None:
            return REST_M[name].translation.copy()
        return posed[parent] @ (REST_M[parent].inverted() @ REST_M[name].translation)

    def place(name, head, direction=None, twist=0.0):
        rot = REST_M[name].to_3x3()
        if direction is None:  # keep the rest orientation relative to the parent
            parent = PARENT[name]
            delta = (posed[parent].to_3x3() @ REST_M[parent].to_3x3().inverted()) if parent else Matrix.Identity(3)
            rot = delta @ rot
        else:
            q = rest_dir(name).rotation_difference(direction.normalized())
            rot = q.to_matrix() @ rot
            if twist:
                rot = Quaternion(direction.normalized(), twist).to_matrix() @ rot
        m = rot.to_4x4()
        m.translation = head
        posed[name] = m
        return m

    place("hips", REST_M["hips"].translation + (t["pelvis"] - P))
    place("spine", fk_head("spine"), t["chest"] - fk_head("spine"))
    chest = posed["spine"] @ (REST_M["spine"].inverted() @ C)
    place("neck", fk_head("neck"), t["head"] - chest)
    place("head", fk_head("head"), (t["head"] - chest) + t.get("nod", V((0, 0, 0))))
    for tag, s in (("R", 1), ("L", -1)):
        place(f"clavicle_{tag}", fk_head(f"clavicle_{tag}"))
        sh = fk_head(f"upperarm_{tag}")
        a, b = bone_len(f"upperarm_{tag}"), bone_len(f"forearm_{tag}")
        elbow = two_bone(sh, t[f"hand_{tag}"], t[f"elbow_{tag}"], a, b)
        place(f"upperarm_{tag}", sh, elbow - sh)
        place(f"forearm_{tag}", fk_head(f"forearm_{tag}"), t[f"hand_{tag}"] - elbow)
        place(f"hand_{tag}", fk_head(f"hand_{tag}"))
        hip = fk_head(f"thigh_{tag}")
        a, b = bone_len(f"thigh_{tag}"), bone_len(f"shin_{tag}")
        knee = two_bone(hip, t[f"foot_{tag}"], t[f"knee_{tag}"], a, b)
        place(f"thigh_{tag}", hip, knee - hip)
        place(f"shin_{tag}", fk_head(f"shin_{tag}"), t[f"foot_{tag}"] - knee)
        place(f"foot_{tag}", fk_head(f"foot_{tag}"), t.get("toe", V((0, 1, 0))))
    return posed


def apply(posed):
    """Armature-space matrices -> pose-bone local transforms (computed directly, no depsgraph round trips)."""
    for name, _, _, parent in BONES:
        pb = rig.pose.bones[name]
        if parent is None:
            basis = REST_M[name].inverted() @ posed[name]
        else:
            rel_rest = REST_M[parent].inverted() @ REST_M[name]
            basis = rel_rest.inverted() @ posed[parent].inverted() @ posed[name]
        pb.rotation_mode = "QUATERNION"
        pb.rotation_quaternion = basis.to_quaternion()
        pb.location = basis.translation if parent is None else V((0, 0, 0))


def mirror(t):
    """Fill the _L targets from _R ones given as (x, y, z) with x on the agent's right."""
    out = dict(t)
    for k, v in t.items():
        if k.endswith("_R") and k[:-2] + "_L" not in t:
            out[k[:-2] + "_L"] = side(v, -1)
    return out


# Agent-space targets. The reference's station space is shifted by +0.5 in y (its agent sat at y = -0.5); the seated
# pelvis is 3 cm lower so the thighs rest on the seat (top at 0.495 m) instead of hovering over it.
SEATED_LEGS = dict(foot_R=V((0.13, 0.52, 0.045)), knee_R=V((0.12, 0.48, 0.58)))
BASE = {
    "standing": mirror(dict(pelvis=P, chest=C, head=H, hand_R=REST["W"] + V((0, 0.03, 0.01)), elbow_R=REST["E"] + V((0.03, -0.1, 0)),
                            foot_R=REST["F"], knee_R=REST["K"] + V((0, 0.2, 0)))),
    "typing": mirror(dict(pelvis=V((0, 0, 0.60)), chest=V((0, 0.07, 0.87)), head=V((0, 0.14, 1.19)),
                          hand_R=V((0.13, 0.60, 0.795)), elbow_R=V((0.30, 0.28, 0.76)), **SEATED_LEGS)),
    "reading": mirror(dict(pelvis=V((0, 0.02, 0.60)), chest=V((0, 0.14, 0.87)), head=V((0, 0.29, 1.15)),
                           nod=V((0, 0.08, -0.06)),
                           hand_R=V((0.05, 0.30, 1.05)), elbow_R=V((0.22, 0.48, 0.78)),
                           hand_L=V((-0.28, 0.66, 0.795)), elbow_L=V((-0.34, 0.32, 0.76)), **SEATED_LEGS)),
    "done": mirror(dict(pelvis=V((0, -0.03, 0.60)), chest=V((0, -0.13, 0.87)), head=V((0, -0.2, 1.18)),
                        hand_R=V((0.09, -0.29, 1.22)), elbow_R=V((0.40, -0.14, 1.22)),
                        foot_R=V((0.15, 0.72, 0.045)), knee_R=V((0.13, 0.45, 0.6)), toe=V((0, 0.35, 1)))),
}


def wave(t, cycles=1.0, phase=0.0):
    return math.sin(2 * math.pi * (cycles * t + phase))


def idle(pose, t):
    """The pose at loop time t in [0, 1): small, seamless motion around it (every term is periodic in t)."""
    g = {k: (v.copy() if isinstance(v, Vector) else v) for k, v in BASE[pose].items()}
    breathe = wave(t)
    g["chest"] += V((0, 0.003 * breathe, 0.004 * breathe))
    if pose == "typing":
        for tag, ph in (("R", 0.0), ("L", 0.5)):  # alternating taps, four per hand per loop
            g[f"hand_{tag}"] += V((0.006 * wave(t, 2, ph + 0.1), 0.004 * wave(t, 1, ph), -0.011 * max(0.0, wave(t, 4, ph))))
        g["head"] += V((0.004 * wave(t, 1, 0.25), 0, 0.003 * breathe))
    elif pose == "reading":
        g["hand_L"] += V((0.012 * wave(t, 1), 0.008 * wave(t, 2, 0.3), 0))  # a hand on the mouse, scrolling
        g["head"] += V((0.003 * wave(t, 1, 0.5), 0.004 * breathe, -0.004 * breathe))
    elif pose == "done":
        g["head"] += V((0.018 * wave(t, 1), 0, 0.004 * breathe))
        for tag, s in (("R", 1), ("L", -1)):
            g[f"elbow_{tag}"] += V((0.01 * s * breathe, 0, 0.01 * breathe))
    elif pose == "standing":
        g["pelvis"] += V((0.006 * wave(t, 1, 0.25), 0, 0.002 * breathe))
        g["head"] += V((0.006 * wave(t, 1, 0.25), 0, 0.004 * breathe))
        for tag in ("R", "L"):
            g[f"hand_{tag}"] += V((0, 0.006 * breathe, 0.003 * breathe))
    return g


LOOP = 48  # frames at 24 fps: 2 s
STEP = {"typing": 3, "reading": 6, "done": 6, "standing": 6}
rig.animation_data_create()
for pose in ("typing", "reading", "done", "standing"):
    act = bpy.data.actions.new(pose)
    act.use_fake_user = True
    rig.animation_data.action = act
    prev = {}
    for f in range(0, LOOP + 1, STEP[pose]):
        apply(solve(idle(pose, (f % LOOP) / LOOP)))
        for name, _, _, parent in BONES:
            pb = rig.pose.bones[name]
            q = pb.rotation_quaternion.copy()
            if name in prev and prev[name].dot(q) < 0:  # stay on one hemisphere so keys interpolate the short way
                q.negate()
                pb.rotation_quaternion = q
            prev[name] = q
            pb.keyframe_insert("rotation_quaternion", frame=f)
            if parent is None:
                pb.keyframe_insert("location", frame=f)
    nsrt.log("pose", pose, "keys", LOOP // STEP[pose] + 1)

# linear keys: the loops are sampled densely enough, and LINEAR keeps the glTF clips a third the size of CUBICSPLINE
for act in bpy.data.actions:
    for layer in getattr(act, "layers", []):
        for strip in layer.strips:
            for bag in strip.channelbags:
                for fc in bag.fcurves:
                    for kp in fc.keyframe_points:
                        kp.interpolation = "LINEAR"
    for fc in getattr(act, "fcurves", []) or []:
        for kp in fc.keyframe_points:
            kp.interpolation = "LINEAR"

rig.animation_data.action = None
for pb in rig.pose.bones:
    pb.rotation_quaternion = (1, 0, 0, 0)
    pb.location = (0, 0, 0)

nsrt.save_work_blend("office-agent.blend")
bpy.ops.export_scene.gltf(
    filepath=os.path.join(nsrt.ASSETS, "office-agent.glb"),
    export_format="GLB", export_image_format="NONE", export_texcoords=False, export_normals=True,
    export_materials="EXPORT", export_apply=False, export_yup=True, export_extras=False, export_cameras=False,
    export_lights=False, export_draco_mesh_compression_enable=False, export_animations=True,
    export_animation_mode="ACTIONS", export_anim_single_armature=True, export_force_sampling=False,
    export_optimize_animation_size=True, export_reset_pose_bones=True, export_skins=True, export_all_influences=False,
    export_morph=False, export_def_bones=False, export_leaf_bone=False, export_rest_position_armature=True,
)
nsrt.log("wrote office-agent.glb", f"{os.path.getsize(os.path.join(nsrt.ASSETS, 'office-agent.glb')) / 1024:.0f} KB")
nsrt.record("agent")
