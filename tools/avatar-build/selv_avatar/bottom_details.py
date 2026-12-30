"""The images `bottoms.py`'s garments wear: seams, pockets, stitching, creases.

Jeans use the photographed denim and sculpted folds of MakeHuman's CC0 pair,
with the maker's label and the stitched pocket emblem taken out. The rest are
drawn: every texel knows where on the body it lies, so a pocket is placed in
metres. `detail.py` says what an image holds.
"""
from __future__ import annotations

import os

import numpy as np
from scipy import ndimage as ndi

from . import detail, geom
from .bottoms import DRESS_WAIST_V, JEANS_SHEET, SKIRT_V, leg_axis, smoothstep
from .proxies import cc0_folder

SIZE = 1024
SOURCE = "male_casualsuit03"

# In 1600ths of the jeans sheet: (outline, half width, where to copy cloth from).
PATCHES = [
    (((436, 296), (490, 325), (560, 343), (632, 248)), 11, (0, 34)),       # emblem, one pocket
    (((968, 224), (1020, 275), (1052, 318), (1210, 256)), 11, (0, 34)),    # and the other
    (((430, 212), (545, 226), (632, 184)), 25, (0, 62)),
    (((972, 170), (1075, 184), (1204, 176)), 25, (0, 62)),
]
LABEL = [(0.617, 0.010, 0.722, 0.077), (0.170, 0.058, 0.245, 0.077)]


def raster(uv: np.ndarray, tris: np.ndarray, values: np.ndarray, size: int = SIZE):
    """Per texel, the interpolated `values`; and which texels are covered."""
    out = np.zeros((size, size, values.shape[1]))
    used = np.zeros((size, size), dtype=bool)
    p = uv * size - 0.5
    for t in tris:
        a, b, c = p[t]
        lo = np.maximum(np.floor(np.minimum(np.minimum(a, b), c)).astype(int), 0)
        hi = np.minimum(np.ceil(np.maximum(np.maximum(a, b), c)).astype(int), size - 1)
        det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(det) < 1e-9 or (hi < lo).any():
            continue
        x, y = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
        w1 = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det
        w2 = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det
        m = (w1 >= -1e-3) & (w2 >= -1e-3) & (w1 + w2 <= 1.001)
        if m.any():
            w = np.stack([1 - w1[m] - w2[m], w1[m], w2[m]], axis=1)
            out[y[m], x[m]] = w @ values[t]
            used[y[m], x[m]] = True
    return out, used


def to_path(x, y, points):
    """Distance from each texel to a polyline."""
    best = np.full(np.shape(x), np.inf)
    for (ax, ay), (bx, by) in zip(points[:-1], points[1:]):
        dx, dy = bx - ax, by - ay
        t = np.clip(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1)
        best = np.minimum(best, np.hypot(x - ax - t * dx, y - ay - t * dy))
    return best


def groove(d, width=0.0016):
    return np.exp(-(d / width) ** 2)


def slopes(H: np.ndarray, step_x, step_y) -> np.ndarray:
    """A height map in metres as a tangent-space normal image."""
    gx = np.gradient(H, axis=1) / step_x
    gy = -np.gradient(H, axis=0) / step_y          # up the image
    n = np.stack([-gx, -gy, np.ones_like(H)], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n


def together(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    n = np.stack([a[..., 0] + b[..., 0], a[..., 1] + b[..., 1], np.ones(a.shape[:2])], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True)
    return n


def store(folder: str, name: str, n: np.ndarray, shade: np.ndarray, used: np.ndarray) -> int:
    return detail.save(os.path.join(folder, f"cloth_{name}.jpg"), detail.pack(n * 0.5 + 0.5, shade, used))


# --------------------------------------------------------------------------
class Denim:
    def __init__(self, ctx, uv, tris):
        folder = cc0_folder(ctx.system, "clothes", SOURCE)
        self.used = raster(uv, tris, np.ones((len(uv), 1)))[1]
        self.colour = self.clean(self.sheet(os.path.join(folder, SOURCE + "_diffuse.png")))
        n = self.clean(self.sheet(os.path.join(folder, SOURCE + "_normal.png"))) * 2 - 1
        n[~self.used] = [0, 0, 1]
        self.normal = n

    @staticmethod
    def sheet(path: str) -> np.ndarray:
        img = detail.read(path, 2048)
        a, b, c, d = (int(v * 2048) for v in (JEANS_SHEET[0], JEANS_SHEET[1], JEANS_SHEET[2], JEANS_SHEET[3]))
        out = np.stack([ndi.zoom(img[b:d, a:c, k], (SIZE / (d - b), SIZE / (c - a)), order=1) for k in range(3)], axis=2)
        return out[:SIZE, :SIZE]

    @staticmethod
    def clean(img: np.ndarray) -> np.ndarray:
        k = SIZE / 1600
        y, x = np.mgrid[0:SIZE, 0:SIZE]
        for line, half, (dx, dy) in PATCHES:
            d = to_path(x, y, [(a * k, b * k) for a, b in line])
            w = np.clip((half * k - d) / 2.0 + 0.5, 0, 1)[..., None]
            img = img * (1 - w) + np.roll(img, (-int(dy * k), -int(dx * k)), axis=(0, 1)) * w
        return detail.erase(img, LABEL)

    def shade(self) -> np.ndarray:
        fine = detail.neutral(self.colour, self.used, spread=0.02)
        lin = (self.colour @ detail.LUM) ** 2.2
        w = ndi.gaussian_filter(self.used * 1.0, 20)
        broad = ndi.gaussian_filter(lin * self.used, 20) / np.maximum(w, 1e-3)
        worn = np.clip(broad / broad[self.used].mean(), 0.4, 2.2) ** 0.28     # knees and thighs rub pale
        both = fine ** 0.75 * worn
        return np.where(self.used, np.clip(1 + 0.6 * (both - 1), 0.55, 1.4), 1.0)      # gentle enough for white denim

    def folds(self, amount: float) -> np.ndarray:
        """Only the big creases: no stitching, no pockets."""
        w = np.maximum(ndi.gaussian_filter(self.used * 1.0, 6), 1e-3)
        n = np.stack([ndi.gaussian_filter(self.normal[..., i] * self.used, 6) / w for i in range(3)], axis=2)
        hip = smoothstep(0.08, 0.3, np.linspace(0, 1, SIZE))[:, None]
        return np.stack([n[..., 0] * amount * hip, n[..., 1] * amount * hip, np.ones((SIZE, SIZE))], axis=2)


class Legs:
    """Where each texel of a trouser sheet is, in terms a cutter would use."""

    def __init__(self, suit, V, skin):
        P, self.used = raster(skin.uv, skin.tris, V[skin.of])
        x, y, z = P[..., 0], P[..., 1], P[..., 2]
        self.x, self.y, self.z = x, y, z
        zc = float(suit.torso_z)
        round_ = np.abs(np.arctan2(x, z - zc))
        top = V[V[:, 1] > V[:, 1].max() - 0.06]
        a = np.abs(np.arctan2(top[:, 0], top[:, 2] - zc))
        bins = np.linspace(0, np.pi, 25)
        rim = np.array([top[np.abs(a - b) < 0.16, 1].max(initial=-1) for b in bins])
        rim = np.where(rim < 0, V[:, 1].max(), rim)
        self.h = np.interp(round_, bins, ndi.gaussian_filter1d(rim, 1.5)) - y
        self.s = round_ * 0.152                         # metres round from the centre front, at the hip
        side = np.where(x >= 0, 1, -1)
        flat = np.stack([x, y, z], axis=-1).reshape(-1, 3)
        c = leg_axis(suit, flat, side.ravel()).reshape(SIZE, SIZE, 2)
        dx, dz = (x - c[..., 0]) * side, z - c[..., 1]
        self.r = np.hypot(dx, dz)
        self.phi = np.arctan2(dz, dx)                   # 0 at the side seam, + to the front
        self.front = z > zc
        self.hem = y - V[:, 1].min()
        ok = ndi.binary_erosion(self.used, iterations=2)
        self.step_x = np.median(np.linalg.norm(np.gradient(P, axis=1), axis=2)[ok])
        self.step_y = np.median(np.linalg.norm(np.gradient(P, axis=0), axis=2)[ok])
        self.edge = ndi.distance_transform_edt(self.used) * 0.5 * (self.step_x + self.step_y)


def trousers(legs: Legs, denim: Denim):
    H, S = np.zeros((SIZE, SIZE)), np.ones((SIZE, SIZE))

    def cut(d, deep, where=1.0, dark=0.35, width=0.0016):
        nonlocal H, S
        g = groove(d, width) * where
        H = H - g * deep
        S = S * (1 - dark * g)

    k = legs
    band = 0.040
    H += 0.0008 * smoothstep(band + 0.001, band - 0.001, k.h)
    cut(np.abs(k.h - band), 0.0008)
    below = smoothstep(band - 0.001, band + 0.002, k.h)
    cut(np.abs(k.phi) * k.r, 0.0007, below, 0.28)                                           # side seam
    cut(k.edge, 0.0007, smoothstep(0.05, 0.07, k.h) * smoothstep(0.01, 0.03, k.hem), 0.25)   # inseam, seat seam
    # slant pockets, with an edge that stands off the hip a little
    p = to_path(k.s, k.h, [(0.128, band), (0.205, 0.205)])
    cut(p, 0.0013, below * k.front, 0.5, 0.0018)
    cut(np.abs(p - 0.006), 0.0003, below * k.front * (k.h < 0.2), 0.1, 0.0011)
    # fly: the edge down the middle and its J of stitching
    J = to_path(k.x, k.h, [(0.033, band), (0.033, 0.135), (0.028, 0.155), (0.016, 0.170), (0.0, 0.176)])
    cut(J, 0.0005, below * k.front * (k.x > 0), 0.2, 0.0012)
    # one welt pocket each side at the back
    dx, dy = np.abs(k.s - 0.355), np.abs(k.h - 0.108)
    box = np.maximum(dx - 0.062, dy - 0.0055)
    cut(np.abs(box), 0.0008, ~k.front, 0.35)
    cut(np.where(dx < 0.062, dy, 1), 0.0010, ~k.front, 0.45, 0.0012)
    # belt loops
    for at in (0.085, 0.225, 0.345, 0.476):
        on = np.maximum(np.abs(k.s - at) - 0.005, np.abs(k.h - 0.022) - 0.024)
        H += 0.0014 * smoothstep(0.0008, -0.0008, on)
        S *= 1 - 0.3 * groove(on - 0.001, 0.0016)
    # pressed crease, front and back
    crease = (np.pi / 2 - np.abs(k.phi)) * k.r
    along = smoothstep(0.16, 0.30, k.h) * smoothstep(1.05, 1.2, np.abs(k.phi))
    H += 0.0013 * np.exp(-np.abs(crease) / 0.005) * along
    S *= 1 + 0.07 * np.exp(-np.abs(crease) / 0.003) * along
    cut(np.abs(k.hem - 0.035), 0.0002, 1.0, 0.05)
    n = slopes(ndi.gaussian_filter(H, 0.6), k.step_x, k.step_y)
    return together(n, denim.folds(0.5)), S, k.used


def leggings(legs: Legs):
    H, S = np.zeros((SIZE, SIZE)), np.ones((SIZE, SIZE))
    k = legs
    for d, w in ((np.abs(k.h - 0.062), 1.0), (np.abs(k.h - 0.066), 0.6), (np.abs(k.hem - 0.022), 0.6),
                 (np.abs(k.edge - 0.003), 0.7 * smoothstep(0.08, 0.1, k.h)), (k.edge, smoothstep(0.08, 0.1, k.h))):
        g = groove(d, 0.0012) * w
        H -= 0.0006 * g
        S *= 1 - 0.25 * g
    H += 0.0009 * smoothstep(0.064, 0.058, k.h)
    # a stretched knit bunches where the leg bends
    rng = np.random.default_rng(11)
    ripple = ndi.gaussian_filter(rng.normal(size=(SIZE, SIZE)), (3.2, 26))
    ripple /= ripple.std()
    ahead = 0.5 + 0.5 * np.sin(k.phi)
    knee = np.exp(-((k.y - 0.47) / 0.05) ** 2) * (0.3 + 0.7 * (1 - ahead))
    ankle = np.exp(-((k.y - 0.12) / 0.045) ** 2)
    hip = np.exp(-((k.y - 0.80) / 0.035) ** 2) * ahead * 0.25
    H += 0.00055 * ripple * (knee + ankle + hip)
    return slopes(ndi.gaussian_filter(H, 0.7), k.step_x, k.step_y), S, k.used


def tube(zip_to: float, waist_v: float | None):
    """Skirts and dresses, drawn straight into their (round, down) sheet."""
    v, u = (np.mgrid[0:SIZE, 0:SIZE] + 0.5) / SIZE
    H, S = np.zeros((SIZE, SIZE)), np.ones((SIZE, SIZE))
    around = 0.92

    def cut(d, deep, where=1.0, dark=0.2, width=0.0016):
        nonlocal H, S
        g = groove(d, width) * where
        H = H - g * deep
        S = S * (1 - dark * g)

    if waist_v is None:
        (a, va), (b, vb) = SKIRT_V
        down = np.where(v < va, v * a / va, 1.0)
        up = np.where(v > vb, (1 - v) * b / (1 - vb), 1.0)
        step_y = a / va / SIZE
    else:
        rest = (v - waist_v) / (1 - waist_v)
        down = np.where(rest < 0.2, rest * 0.12 / 0.2, 1.0)       # below the waist seam; negative on the bodice
        up = np.where(rest > 0.8, (1 - rest) * 0.10 / 0.2, 1.0)
        down = np.where(v < waist_v, (v - waist_v) * 0.40 / waist_v, down)
        step_y = 0.40 / waist_v / SIZE
    side = np.minimum(np.abs(u - 0.25), np.abs(u - 0.75)) * around
    back = np.minimum(u, 1 - u) * around
    dart = lambda at: np.minimum(np.abs(u - at), np.abs(1 - u - at)) * around
    if waist_v is None:
        band = 0.034
        H += 0.0009 * smoothstep(band + 0.001, band - 0.001, down)
        cut(np.abs(down - band), 0.0009)
        cut(np.abs(down - band + 0.004), 0.0003, 1.0, 0.1, 0.0011)
        below = smoothstep(band - 0.001, band + 0.002, down)
        cut(dart(0.105), 0.0006, below * smoothstep(0.155, 0.12, down), 0.25)
        cut(dart(0.385), 0.0005, below * smoothstep(0.125, 0.09, down), 0.22)
    else:
        below = 1.0
        cut(np.abs(down), 0.0009)
        for at, tall in ((0.095, 0.17), (0.40, 0.13)):
            cut(dart(at), 0.0006, smoothstep(-tall - 0.03, -tall, down) * smoothstep(0.09, 0.05, down), 0.25)
    cut(side, 0.0006, below, 0.15)
    # a concealed zip: a lapped edge and the line of stitching beside it
    closed = below * smoothstep(zip_to + 0.004, zip_to, down)
    cut(back, 0.0010, below, 0.35)
    cut(np.abs(back - 0.007), 0.0004, closed, 0.12, 0.0011)
    cut(np.abs(up - 0.024), 0.0003, 1.0, 0.13, 0.0013)
    return slopes(ndi.gaussian_filter(H, 0.6), around / SIZE, step_y), S, np.ones((SIZE, SIZE), dtype=bool)


def paint(ctx, suit, patterns: dict, folder: str) -> dict[str, int]:
    """Write every image; `patterns` are the flat cuts, before they were hung."""
    V, skin = patterns["jeans"]
    denim = Denim(ctx, skin.uv, skin.tris)
    lv, ls = patterns["leggings"]
    images = {
        "jeans": (denim.normal, denim.shade(), denim.used),
        "trousers": trousers(Legs(suit, V, skin), denim),
        "leggings": leggings(Legs(suit, lv, ls)),
        "skirt": tube(0.17, None),
        "dress": tube(0.10, DRESS_WAIST_V),
    }
    return {name: store(folder, name, *image) for name, image in images.items()}
