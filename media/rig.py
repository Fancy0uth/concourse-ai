"""LAM Audio2Expression + original 3D airport concierge, no reference face.

The mesh and materials in this module are authored for this project. GL stays
on a single worker thread. Each 16 kHz utterance produces timestamped ARKit
weights, not an amplitude envelope. No camera image is used by this renderer.
"""
from concurrent.futures import ThreadPoolExecutor
import math
from pathlib import Path
from threading import Lock

import numpy as np
import onnxruntime as ort

from speech import RATE
from portrait_shader import VERTEX, FRAGMENT
from expression import controls, prosody
from wardrobe import DEFAULT, GUIDES, hairstyle, outfit

FPS, WIDTH, HEIGHT = 30, 480, 620

# Authored face shapes are independent of the visitor's palette or outfit.
# Jaw taper, chin projection, cheek volume, bridge width. The second tuple
# controls lid opening, brow angle, iris tint and vermilion height.
FEATURES = {
    "lan":  ((.195, .45, 1.08, .97), (1., .01, .20, 1.)),
    "zhu":  ((.132, .41, .86, 1.1), (.93, -.04, .37, .93)),
    "ning": ((.221, .43, .95, .91), (.97, .068, .54, .95)),
    "bo":   ((.109, .48, .89, 1.14), (.92, .02, .29, .89)),
    "mi":   ((.173, .46, 1.18, 1.12), (1.04, -.025, .37, 1.13)),
    "zhou": ((.149, .42, .91, 1.04), (.91, -.074, .61, .91)),
    "lin":  ((.236, .41, 1.16, .95), (1.02, .059, .27, 1.04)),
    "ran":  ((.165, .45, 1.13, 1.03), (.98, .019, .16, 1.09)),
    "chen": ((.117, .48, .9, 1.08), (.94, .053, .41, .96)),
    "ying": ((.206, .43, .99, .99), (.955, -.041, .50, .92)),
    "mu":   ((.19, .46, .97, 1.06), (1., -.064, .21, 1.05)),
    "xu":   ((.132, .445, 1.02, 1.02), (.975, .038, .32, .98)),
}


class LamPose:
    def __init__(self, root):
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 4
        opts.inter_op_num_threads = 1
        opts.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(str(root / "lam-audio/lam-int8.onnx"), opts,
                                           providers=["CPUExecutionProvider"])
        self.lock = Lock()

    def __call__(self, pcm):
        for poses in self.stream(pcm):
            pass
        return poses

    def perform(self, pcm):
        """Keep the 52 original model weights followed by four speech controls."""
        accents = prosody(pcm, FPS, RATE)
        for prefix in self.stream(pcm):
            yield np.concatenate((prefix, accents[:len(prefix)]), axis=1)

    def stream(self, pcm):
        """Publish a playable prefix after each 2s window.

        Each next window starts 1.6s later. The first 48 frames are final and
        only the 12-frame lookahead is cross-faded. Padding stays off the wire.
        """
        count = max(1, round(len(pcm) * FPS / RATE))
        poses = np.zeros((count, 52), np.float32)
        for start in range(0, max(1, count - 12), 48):
            offset = round(start * RATE / FPS)
            wave = np.zeros((1, 2 * RATE), np.float32)
            samples = pcm[offset:offset + 2 * RATE]
            wave[0, :len(samples)] = samples
            with self.lock:
                prediction = self.session.run(None, {"audio_waveform": wave})[0][0]
            end = min(count, start + 60)
            if start:
                mix = np.arange(1, 13, dtype=np.float32)[:, None] / 13
                poses[start:start + 12] *= 1 - mix
                poses[start:start + 12] += prediction[:12] * mix
            first = 12 if start else 0
            poses[start + first:end] = prediction[first:end - start]
            # Return a new buffer. The renderer can still use the last prefix.
            yield np.clip(poses[:end], 0, 1)


BACKGROUND = """
#version 330
out vec4 color;
void main(){
    vec2 uv=gl_FragCoord.xy/vec2(480.,620.);
    vec3 c=mix(vec3(.045,.143,.235),vec3(.215,.424,.566),uv.y);
    c+=vec3(.24,.29,.23)*exp(-5.*dot(uv-vec2(.85,.57),uv-vec2(.85,.57)));
    c+=vec3(.24,.18,.075)*exp(-27.*dot(uv-vec2(.09,.33),uv-vec2(.09,.33)));
    c+=vec3(.045,.075,.065)*(1.-smoothstep(.0,.072,abs(uv.x-.86+uv.y*.22)));
    c+=vec3(.1,.141,.098)*(1.-smoothstep(.0,.057,abs(uv.x-.09-uv.y*.10)));
    color=vec4(c,1.);
}
"""


def face_shade(face, layers):
    """Bake soft hair, brim and eyewear shadows in the head's local frame.

    The mostly rigid accessories and face turn together. Project their depths
    onto three planes facing the area light once per look. Only two scalar
    weights live on each face vertex. No camera, texture or per-frame readback.
    """
    import cv2
    occluders = [a[:, :3] for a in layers if a[0, 9] in (2, 4, 5)]
    if not occluders:
        return np.zeros((*face.shape[:2], 2), dtype="f4")
    points = np.vstack(occluders).astype("f4")
    points = points[points[:, 2] > 0.]
    on_face = face.reshape(-1, 3).astype("f4")
    weight = np.zeros((len(on_face), 2), dtype="f4")
    for lx, ly, channel in ((-.46, .59, 0), (-.22, .34, 0), (.06, .16, 1)):
        def xy(p):
            x = np.rint(126.+80.*(p[:, 0]-lx*p[:, 2])).astype("i4").clip(0, 255)
            y = np.rint(139.+80.*(p[:, 1]-ly*p[:, 2])).astype("i4").clip(0, 255)
            return y, x
        depth = np.full((256, 256), -2., dtype="f4")
        np.maximum.at(depth, xy(points), points[:, 2])
        depth = cv2.dilate(depth, np.ones((7, 7), dtype=np.uint8))
        gap = depth[xy(on_face)] - on_face[:, 2]
        weight[:, channel] += np.clip((gap-.012)*20., 0., 1.)
    weight[:, 0] *= .5
    weight = weight.reshape(*face.shape[:2], 2)
    result = cv2.GaussianBlur(weight, (9, 9), 1.85)
    result[face[:, :, 2] <= 0] = 0.
    return result


def geometry(style=DEFAULT, look=None):
    """Model-space positions, normals, sRGB pigments and material IDs."""
    g = GUIDES[style] if look is None else {**GUIDES[style], **look.settings}
    vertices, indices = [], []

    def grid(pos, color, mat, detail=None):
        if mat == 1:
            detail = face_shade(pos, vertices)
        rows, cols, _ = pos.shape
        n = np.cross(np.gradient(pos, axis=1), np.gradient(pos, axis=0))
        n[0], n[-1] = n[1], n[-2]
        n /= np.maximum(.00001, np.linalg.norm(n, axis=2, keepdims=True))
        palette = np.broadcast_to([*(v / 255 for v in bytes.fromhex(color)), mat], (rows, cols, 4))
        base = sum(len(a) for a in vertices)
        faces = (np.arange(rows * cols).reshape(rows, cols)[:-1, :-1] + base).ravel()
        indices.append(faces[:, None] + np.array([0, 1, cols, cols, 1, cols + 1]))
        uv = detail if detail is not None else pos[:, :, :2]
        vertices.append(np.concatenate([pos, n, palette, uv], axis=-1).reshape(-1, 12))

    def ellipsoid(center, radius, color, mat, roll=0., sculpt=None, resolution=26):
        theta, phi = np.meshgrid(np.linspace(-math.pi, math.pi, resolution * 2 + 1),
                                 np.linspace(-math.pi / 2, math.pi / 2, resolution + 1))
        x, y, z = np.sin(theta) * np.cos(phi), np.sin(phi), np.cos(theta) * np.cos(phi)
        if sculpt:
            x, y, z = sculpt(x, y, z)
        x, y, z = x * radius[0], y * radius[1], z * radius[2]
        c, s = math.cos(roll), math.sin(roll)
        detail = None
        if mat == 2:
            long, cross = (x, y) if radius[0] > radius[1] else (y, x)
            # Follow the hair volume instead of drawing stripes in screen space.
            detail = np.stack([cross-.39*z+.17*long**2, long], axis=-1)
        grid(np.stack([x*c-y*s, y*c+x*s, z], axis=-1)+center, color, mat, detail)

    def head(x, y, z):
        # Taper below the cheekbone. The eyes and lips are anchored to the
        # same sculpted surface on every tilt, including partial closures.
        jaw, advance, cheek, bridge = FEATURES[style][0]
        # Move the whole mandibular arch forward. Moving just the visible
        # half would tear at z=0 when the chin dips in front of the neck.
        chin = np.clip((-y-.47)/.56, 0., 1.)
        chin = chin*chin*(3.-2.*chin)
        x = x * (1.0 + .025*y - jaw*np.maximum(0., -y)**1.25
                 - .048*chin**2 + .012*np.exp(-((y+.32)/.17)**2))
        bump = lambda cx, cy, rx, ry: np.exp(-((abs(x)-cx)/rx)**2 - ((y-cy)/ry)**2)
        relief = (
            .053 * cheek * bump(.456,-.267,.291,.145)  # malar pads
            - .024 * bump(.49,-.474,.183,.178)
            - .077 * bump(.372,-.069,.213,.125)     # sockets
            + .038 * bump(.358,-.084,.121,.072)     # corneal plane
            + .036 * bump(.36,.075,.255,.082)
            + .106 * bump(.0,-.184,.096*bridge,.202)  # bridge
            + .118 * bump(.0,-.312,.106*bridge,.087)
            + .045 * bump(.111,-.342,.061*bridge,.047)
            - .049 * bump(.0,-.392,.094,.043)
            + .070 * bump(.0,-.55,.274,.159)        # muzzle and lip volumes
            + .017 * bump(.082,-.524,.12,.027)
            + .025 * bump(.0,-.592,.154,.028)
            - .021 * bump(.0,-.657,.17,.04)
            + .068 * bump(.0,-.761,.245,.126)
        )
        front = np.clip(z/.26, 0., 1.)
        # Flatten the rising side of the chin on the front plane. This
        # keeps the teeth behind the nose when the jaw comes forward.
        return x, y, z + front*front*(3.-2.*front)*relief + advance*chin*(1.-.75*np.maximum(z,0.))


    hairstyle(g, ellipsoid, grid)
    ellipsoid((0., 0., 0.), (.943*g["jaw"], 1.132, .816), g["skin"], 1, sculpt=head, resolution=136)
    outfit(g, ellipsoid, grid)
    return np.vstack(vertices).astype("f4"), np.vstack(indices).astype("i4")


class Portrait:
    def __init__(self):
        import moderngl as gl
        self.ctx = ctx = gl.create_standalone_context(require=330)
        self.msaa = ctx.simple_framebuffer((WIDTH, HEIGHT), samples=min(4, ctx.max_samples))
        self.framebuffer = ctx.simple_framebuffer((WIDTH, HEIGHT))
        sky = ctx.program(vertex_shader="""
            #version 330
            void main(){
                gl_Position=vec4(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.,.95,1.);
            }
        """, fragment_shader=BACKGROUND)
        self.sky = ctx.vertex_array(sky, [])
        self.program = ctx.program(vertex_shader=VERTEX, fragment_shader=FRAGMENT)
        self.variants = {}
        self.ctx.enable(gl.DEPTH_TEST)

    def discard(self, look):
        # GL allocation, drawing and disposal all run on the same worker.
        look.settings = None
        for buf in self.variants.pop(look, ()):
            buf.release()

    def draw(self, index, pose, guide=DEFAULT, dark=False, look=None, listening=0.):
        if look is not None and (look.settings is None or look.base != guide):
            raise ValueError("Expired guide")
        key = look or guide
        if key not in self.variants:
            verts, triangles = geometry(guide, look)
            ctx = self.ctx
            vb, ib = ctx.buffer(verts), ctx.buffer(triangles)
            vao = ctx.vertex_array(self.program, [(vb, "3f 3f 3f 1f 2f",
                                   "vertex", "normal", "pigment", "material", "detail")], ib)
            self.variants[key] = (vao, vb, ib)
        self.program["makeup"].value = float(GUIDES[guide]["makeup"])
        self.program["features"].value = FEATURES[guide][1]
        self.msaa.use()
        self.msaa.clear()
        if not dark:
            self.sky.render(vertices=3)
        for name, value in controls(index, pose, listening).items():
            self.program[name].value = value
        self.variants[key][0].render()
        self.ctx.copy_framebuffer(self.framebuffer, self.msaa)
        buffer = self.framebuffer.read(components=3, alignment=1)
        return np.frombuffer(buffer, np.uint8).reshape(HEIGHT, WIDTH, 3)[::-1, :, ::-1].copy()


class LamAvatar:
    device = "OpenGL"

    def __init__(self, root: Path):
        self.pose = LamPose(root)
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="portrait")
        self.model = self.worker.submit(Portrait).result()
        self.pose(np.zeros(RATE, np.float32))
        self.worker.submit(self.model.draw, 0, None).result()

    def frame(self, pos, pose=None, guide=DEFAULT, dark=False, look=None, listening=0.):
        return self.worker.submit(self.model.draw, pos, pose, guide, dark, look, listening).result()

    def discard(self, look):
        self.worker.submit(self.model.discard, look).result()

    def preview(self, look):
        import cv2
        try:
            frame = self.frame(0, None, look.base, False, look)
            card = cv2.resize(frame, (240, 310), interpolation=cv2.INTER_AREA)
            ok, jpeg = cv2.imencode(".jpg", card, [cv2.IMWRITE_JPEG_QUALITY, 88])
            if not ok:
                raise ValueError("Preview failed")
            return jpeg.tobytes()
        finally:
            self.discard(look)
