"""Shoes: a court sneaker, a Chelsea boot and a loafer.

Each starts from one of MakeHuman's CC0 shoe models, which are fitted to this
exact foot: the last (the shape of the thing) is theirs. What sits on it - cup
sole, laces, saddle, boot shaft - is built here, and so is every seam and
stitch, because the source textures are photographs of branded shoes. Only the
loafer keeps its photograph, which is plain leather with the laces taken out.

One shoe is built, the left, and mirrored. Everything is in metres.

A shoe has one image (see detail.py): the model's own layout in the left two
thirds, and a strip on the right for the pieces made here.
"""
from __future__ import annotations

import os

import numpy as np
from scipy import ndimage as ndi
from scipy.interpolate import RegularGridInterpolator
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components

from . import detail, geom
from .parts import Material, Part
from .proxies import Proxy, cc0_folder, rounder
from .textures import rasterise

W, H = 1536, 1024          # pixels of a shoe's image
MM = 1e-3
# where the pieces made here sit in the image, in pixels: x, y, w, h
STRIP = {"wall": (1032, 8, 84, 1008), "lace": (1130, 8, 40, 300), "saddle": (1130, 330, 60, 330),
         "shaft": (1200, 8, 328, 640), "lining": (1200, 660, 328, 60), "plain": (1200, 730, 60, 60), "tab": (1280, 730, 60, 120)}
IDS = {"upper": 1, "under": 2, "welt": 3, "wall": 4, "lace": 5, "saddle": 6, "shaft": 7, "lining": 8, "plain": 9, "tab": 10}

SHOES = {
    "sneakers": dict(source="shoes02", label="Sneakers", trim="#E6E3DA", trimRoughness=0.62, roughness=0.5),
    "boots": dict(source="shoes03", label="Boots", trim="#1D1A19", trimRoughness=0.6, roughness=0.42),
    "flats": dict(source="shoes01", label="Flats", trim="#2B1E17", trimRoughness=0.5, roughness=0.36),
}


def _smooth(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


class Shoe:
    """Pieces of one left shoe, each with its place in the image."""

    def __init__(self):
        self.V, self.T, self.uv, self.color, self.weld, self.local = [], [], [], [], [], []
        self.n = self.welds = 0

    def add(self, V, tris, uv, piece, local=None, color=(1, 1, 1, 1), weld=None):
        n = len(V)
        weld = np.arange(n) if weld is None else np.unique(weld, return_inverse=True)[1]
        loc = np.zeros((n, 2)) if local is None else local
        self.V.append(np.asarray(V, dtype=float))
        self.T.append(np.asarray(tris) + self.n)
        self.uv.append(uv)
        self.color.append(np.broadcast_to(color, (n, 4)).astype(float))
        self.weld.append(weld + self.welds)
        self.local.append(np.concatenate([np.full((n, 1), IDS[piece], dtype=float), loc], axis=1))
        self.n += n
        self.welds += int(weld.max()) + 1

    def grid(self, P, piece, a, b, color=(1, 1, 1, 1), closed=False):
        """A sheet of rows x cols points, outward side to the left of increasing col."""
        r, c = P.shape[:2]
        x, y, w, h = STRIP[piece]
        i, j = np.meshgrid(np.arange(r - 1), np.arange(c - 1), indexing="ij")
        q = np.stack([i * c + j, i * c + j + 1, (i + 1) * c + j + 1, (i + 1) * c + j], axis=-1).reshape(-1, 4)
        A, B = np.broadcast_arrays(np.asarray(a, float), np.asarray(b, float))
        s = (A - A.min()) / max(np.ptp(A), 1e-9)
        t = (B - B.min()) / max(np.ptp(B), 1e-9)
        uv = np.stack([(x + 1 + s * (w - 2)) / W, (y + 1 + t * (h - 2)) / H], axis=-1).reshape(-1, 2)
        weld = np.arange(r * c).reshape(r, c)
        if closed:
            weld[:, -1] = weld[:, 0]
        self.add(P.reshape(-1, 3), geom.quads_to_tris(q), uv, piece, np.stack([A, B], axis=-1).reshape(-1, 2), color, weld.ravel())

    def cat(self):
        return tuple(np.concatenate(x) for x in (self.V, self.T, self.uv, self.color, self.weld, self.local))


class Last:
    """The outside of the source shoe, addressed by z along the foot and by
    distance `g` round the instep from its ridge (outer side positive)."""

    def __init__(self, V, tris):
        self.mesh = geom.TriMesh(V, tris)
        self.z0, self.z1 = float(V[:, 2].min()), float(V[:, 2].max())
        self.zs = np.linspace(self.z0 + 0.004, self.z1 - 0.004, 56)
        self.th = np.radians(np.linspace(-105, 105, 71))
        mid = []
        for z in self.zs:
            near = V[np.abs(V[:, 2] - z) < 0.012]
            mid.append((near[:, 0].min() + near[:, 0].max()) / 2)
        self.mid = ndi.gaussian_filter1d(np.array(mid), 3)
        self.y = 0.012
        dirs = np.stack([np.sin(self.th), np.cos(self.th), 0 * self.th], axis=1)
        r = np.array([geom.radial_table(self.mesh, np.array([m, self.y, z]), dirs)[1] for z, m in zip(self.zs, self.mid)])
        for row in r:   # over the ankle there is no shoe; carry the edge across
            ok = np.isfinite(row)
            if ok.any():
                row[~ok] = np.interp(self.th[~ok], self.th[ok], row[ok])
        self.r = ndi.gaussian_filter(np.nan_to_num(r, nan=0.03), 0.6)
        P = self.r[..., None] * dirs[None]
        step = np.linalg.norm(np.diff(P, axis=1), axis=2)
        g = np.concatenate([np.zeros((len(self.zs), 1)), np.cumsum(step, axis=1)], axis=1)
        self.g = g - g[:, [len(self.th) // 2]]
        self._r = RegularGridInterpolator((self.zs, self.th), self.r, bounds_error=False, fill_value=None)
        self._g = RegularGridInterpolator((self.zs, self.th), self.g, bounds_error=False, fill_value=None)

    def centre(self, z):
        return np.interp(z, self.zs, self.mid)

    def girth(self, V):
        z = np.clip(V[:, 2], self.zs[0], self.zs[-1])
        th = np.clip(np.arctan2(V[:, 0] - self.centre(z), V[:, 1] - self.y), self.th[0], self.th[-1])
        return self._g(np.stack([z, th], axis=1))

    def at(self, g, z, off=0.0):
        g, z = np.broadcast_arrays(np.asarray(g, float), np.asarray(z, float))
        shape = g.shape
        g, z = g.ravel(), z.ravel()

        def point(g, z):
            zc = np.clip(z, self.zs[0], self.zs[-1])
            i = np.clip(np.searchsorted(self.zs, zc) - 1, 0, len(self.zs) - 2)
            f = (zc - self.zs[i]) / (self.zs[i + 1] - self.zs[i])
            th = np.array([(1 - k) * np.interp(x, self.g[a], self.th) + k * np.interp(x, self.g[a + 1], self.th) for x, a, k in zip(g, i, f)])
            r = self._r(np.stack([zc, th], axis=1))
            return np.stack([self.centre(zc) + r * np.sin(th), self.y + r * np.cos(th), z], axis=1)

        e = 0.004
        p = point(g, z)
        n = geom.unit(np.cross(point(g, z + e) - point(g, z - e), point(g + e, z) - point(g - e, z)))
        return (p + n * np.broadcast_to(off, shape).ravel()[:, None]).reshape(shape + (3,)), n.reshape(shape + (3,))


# --------------------------------------------------------------------------
# pieces
# --------------------------------------------------------------------------
def source(ctx, name: str) -> Proxy:
    """The left shoe of a pair, without its sock and loose laces, one step smoother."""
    p = Proxy(ctx, cc0_folder(ctx.system, "clothes", name))
    e = np.concatenate([p.quads[:, [k, (k + 1) % 4]] for k in range(4)])
    n = len(p.V)
    _, label = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    of = label[p.quads[:, 0]]
    left = [k for k in np.unique(of) if p.V[p.quads[of == k]][..., 0].mean() > 0]
    shoe = max(left, key=lambda k: (of == k).sum())
    p.quads, p.quad_uvs = p.quads[of == shoe], p.quad_uvs[of == shoe]
    used, inv = np.unique(p.quads, return_inverse=True)
    p.V, p.quads = p.V[used], inv.reshape(-1, 4)
    rounder(p)
    return p


def add_source(shoe: Shoe, p: Proxy, last: Last, keep, piece: str, color=(1, 1, 1, 1)):
    if not keep.any():
        return
    sub = Proxy.__new__(Proxy)
    sub.V, sub.quads, sub.quad_uvs = p.V, p.quads[keep], p.quad_uvs[keep]
    sub.split()
    P = sub.P
    shoe.add(P, sub.tris, sub.uv * [H / W, 1.0], piece, np.stack([last.girth(P), P[:, 2]], axis=1), color, sub.weld)


def rim(p: Proxy, keep) -> np.ndarray:
    """The edge of the opening, in order, starting at the front."""
    q = p.quads[keep]
    e = np.sort(np.concatenate([q[:, [k, (k + 1) % 4]] for k in range(4)]), axis=1)
    pair, count = np.unique(e, axis=0, return_counts=True)
    edge = pair[count == 1]
    n = len(p.V)
    _, label = connected_components(coo_matrix((np.ones(len(edge)), (edge[:, 0], edge[:, 1])), shape=(n, n)), directed=False)
    top = max(np.unique(label[edge[:, 0]]), key=lambda k: p.V[edge[label[edge[:, 0]] == k]][..., 1].mean())
    edge = edge[label[edge[:, 0]] == top]
    nxt: dict[int, list[int]] = {}
    for a, b in edge:
        nxt.setdefault(int(a), []).append(int(b))
        nxt.setdefault(int(b), []).append(int(a))
    start = max(nxt, key=lambda v: p.V[v, 2])
    loop, prev = [start], None
    while True:
        step = [v for v in nxt[loop[-1]] if v != prev]
        if not step or step[0] == start or len(loop) > len(nxt):
            break
        prev = loop[-1]
        loop.append(step[0])
    L = p.V[loop]
    area = np.sum(L[:, 2] * np.roll(L[:, 0], -1) - np.roll(L[:, 2], -1) * L[:, 0])
    return L if area > 0 else np.roll(L[::-1], 1, axis=0)


def resample(loop, n):
    P = np.concatenate([loop, loop[:1]])
    s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    t = np.linspace(0, s[-1], n)
    return np.stack([np.interp(t, s, P[:, k]) for k in range(3)], axis=1), t


def lining(shoe: Shoe, loop, color, thick=0.003, depth=0.03, wall=None):
    """A padded edge and the inside of the shoe below it."""
    L, t = resample(loop, 57)
    c = L.mean(axis=0)
    inward = geom.unit((c - L) * [1, 0, 1])
    rows = [(0, 0), (0.3 * thick, 0.8 * MM), (0.8 * thick, 0.6 * MM), (thick, -1.5 * MM), (thick * 1.2, -0.3 * depth), (thick * 1.5, -depth)]
    P = np.stack([L + inward * a + np.array([0, b, 0]) for a, b in rows])
    if wall is not None:
        P[-2:] = [resample(w[:-1], 57)[0] for w in wall]
    drop = np.array([0, 1, 2, 4, 12, 30]) * MM
    shoe.grid(P[:, ::-1], "lining", t[None, ::-1], drop[:, None], color, closed=True)


def outline(last: Last, ys, n=96):
    """The shoe seen from above: the widest it gets over the heights `ys`."""
    c = np.array([last.centre(0.09), 0.0, 0.085])
    a = np.linspace(0, 2 * np.pi, 240, endpoint=False)
    dirs = np.stack([np.sin(a), 0 * a, np.cos(a)], axis=1)
    r = np.nanmax([geom.radial_table(last.mesh, c + [0, y, 0], dirs)[1] for y in ys], axis=0)
    r = ndi.gaussian_filter1d(r, 2.0, mode="wrap")
    return resample(c + dirs * r[:, None], n + 1)


def cup_sole(shoe: Shoe, last: Last):
    L, t = outline(last, np.linspace(0.0, 0.012, 4))
    d = np.gradient(L, axis=0)
    d[0] = d[-1] = L[1] - L[-2]
    out = geom.unit(np.stack([-d[:, 2], 0 * d[:, 0], d[:, 0]], axis=1))
    if ((L - L.mean(axis=0)) * out).sum() < 0:
        out = -out
    spring = 0.010 * _smooth((L[:, 2] - (last.z1 - 0.055)) / 0.075) + 0.003 * _smooth((last.z0 + 0.02 - L[:, 2]) / 0.03)
    toe = 0.004 * _smooth((L[:, 2] - (last.z1 - 0.05)) / 0.05)
    # offset from the outline and height, over the lip, down the wall and under
    prof = [(-4, 13), (-0.2, 14.6), (1.4, 15), (2.6, 14.4), (3.1, 12.8), (3.3, 9), (3.3, 3), (3.2, -3), (2.9, -6.5), (2.0, -9), (-0.5, -10), (-8, -10), (-22, -10)]
    P, s = [], [0.0]
    for k, (o, y) in enumerate(prof):
        lift = spring * (1 if y < 8 else 0.8) + (toe if y > 8 else 0)
        ring = L * [1, 0, 1] + out * o * MM
        if o < -8:
            ring = L.mean(axis=0) * [1, 0, 1] + (L * [1, 0, 1] - L.mean(axis=0) * [1, 0, 1]) * [0.05, 1, 0.75]
        P.append(ring + np.stack([0 * lift, y * MM + lift, 0 * lift], axis=1))
        if k:
            s.append(s[-1] + min(np.hypot(o - prof[k - 1][0], y - prof[k - 1][1]), 9) * MM)
    P = np.stack(P)
    shoe.grid(P, "wall", np.array(s)[:, None], t[None], (1, 1, 1, 0), closed=True)


def ribbon(shoe: Shoe, path, up, width, thick, piece="lace", color=(1, 1, 1, 0), taper=False):
    """A flat cord along `path`, `up` pointing off the surface it lies on."""
    n = len(path)
    t = geom.unit(np.gradient(path, axis=0))
    side = geom.unit(np.cross(up, t))
    up = np.cross(t, side)
    a = np.linspace(0, 2 * np.pi, 11)
    c, s = np.cos(a), np.sin(a)
    x = np.sign(c) * np.abs(c) ** 0.7 * width / 2
    y = np.sign(s) * np.abs(s) ** 0.8 * thick / 2
    f = np.ones(n)
    if taper:
        f[0] = f[-1] = 0.3
    P = path[:, None] + (side[:, None] * x[None, :, None] + up[:, None] * y[None, :, None]) * f[:, None, None]
    along = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))])
    shoe.grid(P, piece, (a / (2 * np.pi) * 2 * width)[None], along[:, None], color, closed=True)


LACES = dict(rows=6, z0=0.072, z1=0.126, reach=0.0135)


def laces(shoe: Shoe, last: Last):
    rows = np.linspace(LACES["z1"], LACES["z0"], LACES["rows"])
    reach = LACES["reach"]
    u = np.linspace(0, 1, 12)
    arch = np.sin(np.pi * u) ** 0.6

    def run(g, z, off):
        P, n = last.at(g, z, off)
        ribbon(shoe, P, n, 6.5 * MM, 1.5 * MM)

    run(-reach + 2 * reach * u, np.full(12, rows[0]), (0.2 + 1.6 * arch) * MM)
    for k in range(len(rows) - 1):
        for s, lift in ((1, 1.6), (-1, 2.8)):
            run(s * reach * (1 - 2 * u), rows[k] + (rows[k + 1] - rows[k]) * u, (0.2 + lift * arch) * MM)
    # a bow, laid on the instep
    z = rows[-1] - 0.001
    curve = lambda pts, n: np.stack([ndi.map_coordinates(np.array(pts, float)[:, k], [np.linspace(0, len(pts) - 1, n)], order=3, mode="nearest") for k in range(3)], axis=1)
    for s in (1, -1):
        loop = curve([(0, 0, 4.5), (9, 3, 6), (23, 9, 6.5), (33, 10, 5), (35, 4, 4), (27, -1, 3.2), (12, -2, 4), (0, 0, 4)], 26)
        tail = curve([(0, 1, 4), (7, 8, 5), (15, 19, 3.2), (25, 27, 2.4), (34, 33, 2)], 16)
        for c in (loop, tail):
            P, n = last.at(s * c[:, 0] * MM, z + c[:, 1] * MM, c[:, 2] * MM)
            ribbon(shoe, P, n, 5.5 * MM, 1.4 * MM)
    k = np.linspace(-1, 1, 7)
    P, n = last.at(0 * k, z + 4.5 * MM * k, 5.2 * MM * np.ones(7))
    ribbon(shoe, P, n, 8 * MM, 4.5 * MM, taper=True)


def saddle(shoe: Shoe, last: Last):
    """The strap across a loafer's instep."""
    b = np.linspace(-0.062, 0.062, 45)
    a = np.linspace(-1, 1, 9)
    G, A = np.meshgrid(b, a)
    # wide where it meets the welt, narrow over the middle
    half = 0.0105 + 0.007 * (np.abs(G) / 0.062) ** 2
    z = 0.093 - 0.020 * (np.abs(G) / 0.062) ** 1.5 + A * half
    P, _ = last.at(G, z, 1.7 * MM * np.clip((1 - np.abs(A)) * 9, 0, 1) - 0.3 * MM)
    shoe.grid(P[::-1], "saddle", (A * half)[::-1], G, (1, 1, 1, 1))


def shaft(ctx, shoe: Shoe, last: Last):
    """The quarters and shaft of a boot, over the shoe it is built on."""
    leg = geom.TriMesh(ctx.P0, (lambda t: t[(ctx.P0[t][..., 0].min(axis=1) > 0) & (ctx.P0[t][..., 1].max(axis=1) < 0.35)])(np.concatenate([ctx.group_tris("body"), ctx.group_tris("helper-tights")])))
    n, rows = 57, 40
    phi = np.linspace(0, 2 * np.pi, n)     # 0 at the toe, a quarter turn at the outer side
    dirs = np.stack([np.sin(phi), 0 * phi, np.cos(phi)], axis=1)
    ys = np.linspace(0.02, 0.196, 60)
    ankle = ctx.joint("foot_l")
    c = lambda y: np.stack([np.full_like(y, ankle[0] - 0.004), y, np.full_like(y, 0.022)], axis=-1)
    table, under = [], []
    for y in ys:
        o = c(np.array(y))
        a = np.nan_to_num(geom.radial_table(last.mesh, o, dirs)[1], nan=0)
        b = np.nan_to_num(geom.radial_table(leg, o, dirs)[1], nan=0) + 0.0065
        under.append(a)
        b[b > 0.09] = 0 if y < 0.07 else 0.09
        room = 1 / np.hypot(np.sin(phi) / 0.041, np.cos(phi) / 0.052)
        table.append(np.maximum(np.maximum(a, b), room))
    R, S = np.array(table), np.array(under)
    S[:, -1] = S[:, 0]
    R[:, -1] = R[:, 0]
    # leather bridges the hollows of an ankle
    pad = np.concatenate([R[:, -9:-1], R, R[:, 1:9]], axis=1)
    R = np.maximum(ndi.gaussian_filter(pad, (3.0, 1.2))[:, 8:-8], R * (ys[:, None] < 0.05))
    front = _smooth((np.cos(phi) + 0.2) / 1.1)
    low = 0.030 + 0.036 * front
    high = 0.190 + 0.005 * np.abs(np.cos(phi)) ** 2 - 0.004 * np.abs(np.sin(phi)) ** 4
    v = np.linspace(0, 1, rows)[:, None]
    Y = low + (high - low) * v
    pick = RegularGridInterpolator((ys, phi), R)
    at = np.stack([Y, np.broadcast_to(phi, Y.shape)], axis=-1)
    # the lower edge lies on the shoe; the shaft leaves it gradually
    for k in range(1, len(S)):
        S[k] = np.where(S[k] < 0.02, S[k - 1], S[k])   # above the shoe, carry its edge up
    snug = RegularGridInterpolator((ys, phi), ndi.gaussian_filter(S, 0.8))(at)
    r = pick(at)
    r = snug + (r - snug) * _smooth((Y - low) / 0.03)
    soft = ndi.gaussian_filter(np.concatenate([r[:, -9:-1], r, r[:, 1:9]], axis=1), (2.0, 1.5))[:, 8:-8]
    r = r + (soft - r) * _smooth((Y - low) / 0.02) + 1.4 * MM * np.clip(v * 14, 0, 1)
    P = c(Y) + dirs[None] * r[..., None]
    g = np.cumsum(np.concatenate([[0], np.linalg.norm(np.diff(P[rows // 2], axis=0), axis=1)]))
    shoe.grid(P[::-1], "shaft", g[None], -Y[::-1], (1, 1, 1, 1), closed=True)
    lining(shoe, P[-1, :-1], (0.35, 0.33, 0.3, 1), wall=[c(Y[k]) + dirs * (r[k] - 0.0035)[:, None] for k in (-5, -13)])
    # pull tab
    back = P[-1, n // 2]
    y = np.concatenate([np.linspace(-0.026, 0.007, 9), np.linspace(0.008, -0.022, 8)])
    z = np.concatenate([np.full(9, -0.0012), np.full(8, 0.0045)])
    z[7:11] = [-0.0012, 0.0002, 0.003, 0.0045]
    P2 = back + np.stack([0 * y, y, z], axis=1)
    up = np.stack([0 * y, 0 * y, np.where(np.arange(17) < 9, -1.0, 1.0)], axis=1)
    up[8:10] = [0, 1, 0]
    ribbon(shoe, P2, geom.unit(up), 15 * MM, 1.4 * MM, piece="tab", color=(0.45, 0.45, 0.45, 1))
    return P[-1, :-1]


def build_shoe(ctx, name: str) -> dict:
    p = source(ctx, SHOES[name]["source"])
    if name == "sneakers":
        # a fuller toe box: the model's comes down to a wedge
        n = geom.vertex_normals(p.V, geom.quads_to_tris(p.quads))
        tip = float(p.V[:, 2].max())
        full = _smooth((p.V[:, 2] - tip + 0.085) / 0.055) * _smooth((p.V[:, 1] - 0.004) / 0.014)
        p.V = p.V + (n * [0.7, 1, 0.35] + [0, 0.35, 0]) * (7.5 * MM * full)[:, None]
    last = Last(p.V, geom.quads_to_tris(p.quads))
    shoe = Shoe()
    mid = p.V[p.quads].mean(axis=1)
    if name == "sneakers":
        keep = mid[:, 1] > 0.002
        # the tongue lies lower than the eyestays either side of it
        g = last.girth(p.V)
        sink = _smooth((0.0085 - np.abs(g)) / 0.003) * _smooth((0.131 - p.V[:, 2]) / 0.004) * _smooth((p.V[:, 2] - 0.055) / 0.01)
        n = geom.vertex_normals(p.V, geom.quads_to_tris(p.quads))
        p.V = p.V - n * (1.8 * MM * sink * (p.V[:, 1] > 0.02))[:, None]
        add_source(shoe, p, last, keep, "upper")
        opening = rim(p, np.ones(len(p.quads), bool))
        lining(shoe, opening, (1, 1, 1, 0), thick=0.004)
        cup_sole(shoe, last)
        laces(shoe, last)
    else:
        under, welt = sole_faces(name, p)
        add_source(shoe, p, last, ~welt & ~under, "upper")
        add_source(shoe, p, last, welt, "welt", (0.62, 0.6, 0.58, 1))
        add_source(shoe, p, last, under, "under", (1, 1, 1, 0))
        opening = rim(p, np.ones(len(p.quads), bool))
        if name == "flats":
            lining(shoe, opening, (0.55, 0.5, 0.45, 1), thick=0.002)
            saddle(shoe, last)
        else:
            opening = shaft(ctx, shoe, last)
    return dict(zip(("V", "T", "uv", "color", "weld", "local"), shoe.cat()), opening=opening, last=last)


def sole_faces(name, p: Proxy) -> tuple[np.ndarray, np.ndarray]:
    """(sole and its edge, welt) of a shoe whose model includes them."""
    q, V = p.quads, p.V
    ny = geom.unit(np.cross(V[q[:, 2]] - V[q[:, 0]], V[q[:, 3]] - V[q[:, 1]]))[:, 1]
    key = np.round(np.concatenate([q.reshape(-1, 1), p.quad_uvs.reshape(-1, 2) * 1e5], axis=1)).astype(int)
    key = np.unique(key, axis=0, return_inverse=True)[1].reshape(-1, 4)
    e = np.concatenate([key[:, [k, (k + 1) % 4]] for k in range(4)])
    n = key.max() + 1
    of = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)[1][key[:, 0]]
    upper = of == np.bincount(of).argmax()
    if name == "boots":
        welt = ~upper & (ny > 0.55)
        return ~upper & ~welt, welt
    # here the upper runs on into the sole's edge: count rows of faces up from the sole
    f = np.sort(np.stack([q, np.roll(q, -1, axis=1)], axis=2).reshape(-1, 2), axis=1)
    edge = np.unique(f, axis=0, return_inverse=True)[1].reshape(-1, 4)
    ring = np.where(upper, 99, 0)
    for k in range(1, 9):
        on = np.zeros(edge.max() + 1, dtype=bool)
        on[edge[ring < k]] = True
        ring[(ring == 99) & on[edge].any(axis=1)] = k
    return ring <= 5, (ring > 5) & (ring <= 8)


# --------------------------------------------------------------------------
# the images
# --------------------------------------------------------------------------
def _line(d, width):
    return np.exp(-(d / width) ** 2)


class Paint:
    """Height in millimetres and shade over the image of one shoe."""

    def __init__(self, s: dict):
        uv = s["uv"] * [1.0, H / W]
        val = np.concatenate([s["V"], s["local"]], axis=1)
        img = rasterise(uv, s["T"], val + 1.0, W)[:H]
        self.used = img[..., 0] != 0
        img = img - 1.0
        self.P, self.id = img[..., :3], np.round(img[..., 3]).astype(int)
        self.a, self.b = img[..., 4], img[..., 5]
        self.h, self.shade = np.zeros((H, W)), np.ones((H, W))

    def on(self, *pieces):
        return self.used & np.isin(self.id, [IDS[p] for p in pieces])

    def edge(self, d, m, step=1.0, stitches=1, along=None, inset=2.0, pitch=3.0):
        """A panel edge at d = 0 (mm, positive on the upper panel), with its stitching."""
        self.h += m * step * _smooth((d + 0.5) / 1.0)
        self.shade *= 1 - 0.42 * m * _line(d + 0.5, 0.75)
        for k in range(stitches):
            row = _line(d - inset - 2.0 * k, 0.45) * m
            if along is not None:
                row = row * _smooth((np.sin(along * 2 * np.pi / pitch) + 0.55) / 0.5)
            self.h += 0.28 * row - 0.22 * m * _line(d - inset - 2.0 * k, 1.1)
            self.shade *= 1 + 0.16 * row

    def seam(self, d, m, depth=0.5, width=0.7):
        self.h -= m * depth * _line(d, width)
        self.shade *= 1 - 0.4 * m * _line(d, width)

    def leather(self, ctx, m, grain=0.10, seed=0):
        """Leather grain, laid along each piece."""
        tile = hide(ctx)
        n = len(tile)
        i, j = (np.round(q * 1000 / 0.22).astype(int) for q in (self.a, self.b))
        t = tile[i % n, (j + 37 * seed) % n]
        self.h += m * grain * t
        self.shade *= 1 + 0.05 * m * t

    def crease(self, lines, m):
        g, z = self.a * 1000, self.b * 1000
        for z0, reach, depth, wob in lines:
            d = z - (z0 - 0.0045 * g ** 2 * 0.6 + 1.6 * np.sin(g * 0.11 + wob) + 0.8 * np.sin(g * 0.31 + 2 * wob))
            f = m * depth * _smooth((reach - np.abs(g)) / 14)
            self.h -= f * _line(d, 1.5)
            self.h += 0.6 * f * _line(d - 3.2, 2.2)
            self.shade *= 1 - 0.3 * f * _line(d, 1.2)

    def pack(self, normal=None):
        """Normals from the height; `normal` (x, y up) is added where given."""
        h = ndi.gaussian_filter(self.h, 0.5) * MM
        inner = ndi.binary_erosion(self.used, iterations=2)
        dx = np.linalg.norm(np.gradient(self.P, axis=1), axis=-1)
        dy = np.linalg.norm(np.gradient(self.P, axis=0), axis=-1)
        same = inner & (dx < 0.004) & (dy < 0.004)
        for ax in (0, 1):
            for k in (1, -1):
                same &= np.roll(self.id, k, axis=ax) == self.id
        gx = np.where(same, np.gradient(h, axis=1) / np.maximum(dx, 5e-5), 0)
        gy = np.where(same, np.gradient(h, axis=0) / np.maximum(dy, 5e-5), 0)
        n = np.stack([-gx, gy], axis=-1)
        if normal is not None:
            n = n + normal
        n = n / np.sqrt(1 + (n ** 2).sum(axis=-1, keepdims=True))
        full = np.dstack([n * 0.5 + 0.5, np.ones((H, W))])
        shade = np.clip(self.shade, 0.05, 1.5)
        shade = shade / np.median(shade[self.on("upper")])
        out = np.dstack([full[..., :2], np.sqrt(np.clip(shade, 0, 1.5625) * 0.64)])
        near = ndi.distance_transform_edt(~self.used, return_distances=False, return_indices=True)
        return out[tuple(near)]


_hide = None


def hide(ctx=None):
    """A seamless tile of leather grain: small raised pebbles of every size."""
    global _hide
    if _hide is None:
        from scipy.spatial import cKDTree

        n, rng = 512, np.random.default_rng(7)
        t = np.zeros((n, n))
        yy, xx = np.mgrid[:n, :n]
        for size, share in ((7.0, 1.0), (3.6, 0.6)):
            at = rng.random((int((n / size) ** 2), 2)) * n
            d, _ = cKDTree(at, boxsize=n).query(np.stack([yy, xx], axis=-1).reshape(-1, 2), k=2)
            t += share * np.clip((d[:, 1] - d[:, 0]) / size, 0, 0.6).reshape(n, n)
        t += 0.5 * ndi.gaussian_filter(rng.standard_normal((n, n)), 9, mode="wrap") * 9
        t -= t.mean()
        _hide = np.clip(t / t.std(), -2.5, 2.5)
    return _hide


def paint_sneakers(ctx, s) -> np.ndarray:
    p = Paint(s)
    g, z, y = p.a * 1000, p.b * 1000, p.P[..., 1] * 1000
    up = p.on("upper").astype(float)
    p.leather(ctx, up, 0.05)
    ag = np.abs(g)
    # facing the eyelets are punched in, rounded at the throat
    zf = 116.0
    facing = 25 - np.where(z > zf, np.hypot(ag, (z - zf) * 1.15), ag + 0.10 * np.maximum(zf - z, 0) - 4 * _smooth((80 - z) / 30))
    p.edge(facing, up, 1.0, 2, along=np.where(z > zf, 1.3 * g, z))
    # the gap, and the tongue in it
    gap = np.where(z > 126, np.hypot(g, z - 126), ag) - 8.0
    inside = up * _smooth((0.5 - gap) / 1.0) * (z > 45)
    p.h -= 1.4 * inside
    p.shade *= 1 - inside * (0.22 + 0.38 * _line(gap + 0.5, 3.0))
    p.seam(gap - 0.4, up * (z > 45), 0.2, 0.6)
    # eyelets
    for k in np.linspace(LACES["z1"], LACES["z0"], LACES["rows"]) * 1000:
        d = np.hypot(ag - LACES["reach"] * 1000 - 0.8, z - k)
        p.shade *= 1 - 0.85 * up * _smooth((2.4 - d) / 0.6)
        p.h -= up * 0.8 * _smooth((2.4 - d) / 0.8)
    # toe box, heel counter, collar
    toe = z - (172 - 0.016 * g ** 2)
    p.edge(-toe, up * _smooth((z - 95) / 35), 0.7, 1, along=g)
    dots = up * _smooth((-toe - 6) * 0 + 1) * (toe > 5) * (ag < 19)
    q = np.hypot((g + 3.5) % 7 - 3.5, (z + 3.5) % 7 - 3.5)
    p.h -= 0.5 * dots * _smooth((1.05 - q) / 0.5)
    p.shade *= 1 - 0.5 * dots * _smooth((1.05 - q) / 0.5)
    counter = 24 + 0.22 * np.maximum(50 - y, 0) - z
    p.edge(counter, up * (z < 70), 0.9, 2, along=y)
    o = s["opening"] * 1000
    c = s["last"].centre(p.b) * 1000
    way = o[:, 0] > s["last"].centre(o[:, 2] / 1000) * 1000
    level = lambda q: np.interp(z, *(lambda k: (k[:, 2], ndi.gaussian_filter1d(k[:, 1], 1.5)))(q[np.argsort(q[:, 2])]))
    k = _smooth((p.P[..., 0] * 1000 - c) / 16 + 0.5)
    top = level(o[way]) * k + level(o[~way]) * (1 - k)
    collar = top - y - 11
    m = up * _smooth((46 - z) / 26)
    p.seam(collar, m, 0.7, 0.9)
    p.h += m * 1.2 * np.sin(np.pi * np.clip((top - y) / 11, 0, 1))
    # the wall of the sole: a lip, a stitched channel, faint wear
    w = p.on("wall").astype(float)
    a = p.a * 1000
    p.seam(a - 10.5, w, 0.7, 0.8)
    p.h += w * 0.35 * _line(a - 10.5, 0.5) * _smooth((np.sin(p.b * 1000 * 2 * np.pi / 5) + 0.4) / 0.4)
    p.seam(a - 21.5, w, 0.4, 0.8)
    low = w * _smooth((a - 27) / 6)
    p.shade *= 1 - 0.55 * low
    p.shade *= 1 - 0.35 * w * _smooth((5.5 - a) / 3)
    weave(p)
    line = p.on("lining").astype(float)
    p.shade *= 1 - line * (0.08 + 0.55 * _smooth(p.b * 1000 / 26))
    p.h += line * 0.12 * np.sin(p.a * 1000 * 3) * np.sin(p.b * 1000 * 3)
    # shade under the bow and where the upper meets the sole
    p.shade *= 1 - 0.35 * up * _smooth((20 - y) / 7)
    return p.pack()


def weave(p: Paint):
    m = p.on("lace").astype(float)
    a, b = p.a * 1000, p.b * 1000
    v = np.sin((a + b) * 2 * np.pi / 2.2) * np.sin((a - b) * 2 * np.pi / 2.2)
    p.h += 0.16 * m * v
    p.shade *= 1 - m * (0.06 - 0.07 * v)


def paint_boots(ctx, s) -> np.ndarray:
    p = Paint(s)
    g, z, y = p.a * 1000, p.b * 1000, p.P[..., 1] * 1000
    up = p.on("upper").astype(float)
    leg = p.on("shaft").astype(float)
    p.leather(ctx, up + leg, 0.09)
    p.crease([(140, 46, 0.34, 0.4), (133, 40, 0.26, 2.0), (147, 38, 0.24, 4.0), (126, 30, 0.18, 1.1)], up)
    p.shade *= 1 - 0.3 * up * _smooth((10 - y) / 6)
    # shaft: its lower edge, the elastic, the back strap
    around = p.a / p.a[leg > 0].max() * 2 * np.pi
    height = -p.b * 1000
    low = 30 + 36 * _smooth((np.cos(around) + 0.2) / 1.1)
    total = p.a[leg > 0].max() * 1000
    p.edge(height - low - 1.0, leg, 0.6, 2, along=p.a * 1000, inset=2.4)
    for c in (0.262, 0.738):
        d = np.abs(p.a * 1000 - c * total)
        half = 11 + 9 * _smooth((height - 80) / 100)
        side = np.minimum(half - d, height - 72 - 0.03 * d ** 2)
        m = leg * _smooth((side + 0.4) / 0.8)
        p.edge(-side, leg, 0.9, 2, along=height)
        rib = np.sin(p.a * 1000 * 2 * np.pi / 2.6)
        p.h += m * 0.30 * rib
        p.shade *= 1 - m * (0.68 - 0.08 * rib)
    p.edge(np.minimum(9 - np.abs(p.a * 1000 - total / 2), height - 36), leg, 0.5, 1, along=height)
    p.seam(height - 184, leg * (np.abs(np.sin(around)) < 0.8), 0.25, 0.6)
    # soft folds at the ankle
    for y0, k, d in ((92, 0.5, 0.5), (101, 2.2, 0.4), (84, 4.0, 0.35)):
        line = height - y0 - 4 * np.sin(2 * around + k) - 1.5 * np.sin(5 * around + 2 * k)
        f = leg * d * _smooth((np.cos(around) + 0.1) / 0.8)
        p.h -= f * _line(line, 2.0)
        p.shade *= 1 - 0.12 * f * _line(line, 1.6)
    welt_stitch(p, s)
    p.shade *= 1 - 0.6 * p.on("lining") * _smooth(p.b * 1000 / 30)
    t = p.on("tab").astype(float)
    p.h += 0.2 * t * np.sin(p.a * 1000 * 2 * np.pi / 1.6)
    return p.pack()


def welt_stitch(p: Paint, s):
    w = p.on("welt").astype(float)
    around = np.arctan2(p.P[..., 0] - 0.185, p.P[..., 2] - 0.085) * 95
    y = p.P[..., 1] * 1000
    p.shade *= 1 - 0.12 * w * (np.sin(y * 2.2) > 0.6)
    p.h += 0.06 * w * np.sin(around * 2 * np.pi / 3.2)


def paint_flats(ctx, s) -> np.ndarray:
    p = Paint(s)
    folder = cc0_folder(ctx.system, "clothes", "shoes01")
    col = detail.read(os.path.join(folder, "shoes01_diffuse.png"), 1024)
    nrm = detail.read(os.path.join(folder, "shoes01_normal.png"), 1024)[..., :2] * 2 - 1
    # the painted-on laces go: this one is a slip-on
    lin = np.where(col <= 0.04045, col / 12.92, ((col + 0.055) / 1.055) ** 2.4) @ detail.LUM
    used = p.used[:, :1024] & np.isin(p.id[:, :1024], [IDS["upper"], IDS["welt"], IDS["under"]])
    yy, xx = np.mgrid[:1024, :1024] / 1024
    box = lambda x0, y0, x1, y1, f=0.012: _smooth((xx - x0) / f) * _smooth((x1 - xx) / f) * _smooth((yy - y0) / f) * _smooth((y1 - yy) / f)
    laces_at = np.clip(box(0.36, 0.53, 0.525, 0.72), 0, 1)
    ok = used & (laces_at == 0) & (p.id[:, :1024] == IDS["upper"])
    wide = lambda f, m, sig: ndi.gaussian_filter(f * m, sig) / np.maximum(ndi.gaussian_filter(m.astype(float), sig), 1e-3)
    base = wide(lin, ok, 60)
    ratio = np.clip((lin + 0.01) / (base + 0.01), 0.35, 1.6) ** 0.75
    ratio = ratio * (1 - laces_at) + wide(ratio, ok, 14) * laces_at
    first = np.isin(p.id[:, :1024], [IDS["upper"]])
    p.shade[:, :1024] = np.where(first, ratio, 1.0)
    p.leather(ctx, np.pad(laces_at, ((0, 0), (0, W - 1024))) * p.on("upper"), 0.05)
    n = np.zeros((H, W, 2))
    calm = np.abs(nrm).max(axis=-1) < 0.55
    n[:, :1024] = nrm * (first & calm)[..., None] * (1 - laces_at[..., None]) * 1.5
    sad = p.on("saddle").astype(float)
    p.leather(ctx, sad, 0.07, 1)
    a, b = p.a * 1000, p.b * 1000
    half = 10.5 + 7 * (np.abs(b) / 62) ** 2
    for k in (1, -1):
        d = half - k * a
        p.h += 0.28 * sad * _line(d - 3, 0.45) * _smooth((np.sin(b * 2 * np.pi / 3) + 0.55) / 0.5) - 0.2 * sad * _line(d - 3, 1.0)
        p.shade *= 1 - 0.3 * sad * _smooth((1.2 - d) / 1.2)
    # the slot in the strap
    slot = np.minimum(13 - np.abs(b), 2.6 * (1 - (b / 15) ** 2) - np.abs(a))
    p.edge(-slot, sad * (np.abs(b) < 22), 0.9, 1, along=b, inset=1.8)
    p.shade *= 1 - 0.75 * sad * _smooth((slot + 0.3) / 0.8)
    y = p.P[..., 1] * 1000
    w = p.on("welt").astype(float)
    p.shade *= 1 - 0.10 * w * (np.sin(y * 2 * np.pi / 2.4) > 0.5)
    p.shade *= 1 - 0.5 * p.on("lining") * _smooth(p.b * 1000 / 26)
    return p.pack(n)


PAINT = {"sneakers": paint_sneakers, "boots": paint_boots, "flats": paint_flats}


def shoe_images(ctx, out: str) -> dict[str, int]:
    # sandals and ballet flats have nothing drawn on them, only a sole of another colour
    plain = {"shoe_plain.jpg": detail.save(os.path.join(out, "shoe_plain.jpg"), np.full((8, 8, 3), (0.5, 0.5, 0.8)), 95)}
    return plain | {f"shoe_{n}.jpg": detail.save(os.path.join(out, f"shoe_{n}.jpg"), PAINT[n](ctx, _shoe(ctx, n)), 88) for n in SHOES}


# --------------------------------------------------------------------------
# parts
# --------------------------------------------------------------------------
_built: dict[tuple[int, str], dict] = {}


def _shoe(ctx, name):
    key = (id(ctx), name)
    if key not in _built:
        _built[key] = build_shoe(ctx, name)
    return _built[key]


def hidden(ctx, opening: np.ndarray, margin=0.010) -> list[list[int]]:
    """Every vertex of the foot (and of what is bound to it) inside the shoe,
    as [start, end) runs: all of it but what stands in or above the opening."""
    ids = np.union1d(np.unique(ctx.group_tris("body")), np.unique(ctx.group_tris("helper-tights")))
    P = ctx.P0[ids].copy()
    P[:, 0] = np.abs(P[:, 0])
    c = opening.mean(axis=0)
    ang = np.arctan2(opening[:, 0] - c[0], opening[:, 2] - c[2])
    o = np.argsort(ang)
    a = np.arctan2(P[:, 0] - c[0], P[:, 2] - c[2])
    level = np.interp(a, ang[o], opening[o, 1], period=2 * np.pi)
    reach = np.interp(a, ang[o], np.linalg.norm((opening - c)[o][:, [0, 2]], axis=1), period=2 * np.pi)
    r = np.hypot(P[:, 0] - c[0], P[:, 2] - c[2])
    within = (P[:, 1] < level - margin) | ((r > reach + 0.004) & (P[:, 1] < opening[:, 1].max()))
    runs: list[list[int]] = []
    for i in np.sort(ids[within & (P[:, 1] < 0.3)]):
        if runs and runs[-1][1] == i:
            runs[-1][1] = int(i) + 1
        else:
            runs.append([int(i), int(i) + 1])
    return runs


# --------------------------------------------------------------------------
# shoes with little to them: cut straight from the shape of the foot
# --------------------------------------------------------------------------
def _hull(ctx, ys: float, n: int = 96):
    """The foot from above as one convex line, ordered, with its outward normals."""
    from scipy.spatial import ConvexHull

    P = ctx.P0[np.unique(ctx.group_tris("body"))]
    P = P[(P[:, 0] > 0.01) & (P[:, 1] < ys)]
    h = P[ConvexHull(P[:, [0, 2]]).vertices]
    L, _ = resample(h * [1, 0, 1], n + 1)
    L = L[:-1]
    # a waist on the inner side, where a foot arches
    for k in range(3):
        L[:, k] = ndi.gaussian_filter1d(L[:, k], 2.0, mode="wrap")
    d = np.roll(L, -1, axis=0) - np.roll(L, 1, axis=0)
    out = geom.unit(np.stack([-d[:, 2], 0 * d[:, 0], d[:, 0]], axis=1))
    if ((L - L.mean(axis=0)) * out).sum() < 0:
        L, out = L[::-1], out[::-1]
        d = -d[::-1]
        out = np.where((((L - L.mean(axis=0)) * out).sum() < 0), -out, out)
    return L, out


def _slab(L, out, grow: float, top: float, bottom: float):
    """A sole: rounded edge, flat above and below."""
    mid = L.mean(axis=0)
    rings = [(None, top), (grow - 0.0015, top), (grow, top - 0.0012), (grow, bottom + 0.001), (grow - 0.001, bottom), (None, bottom)]
    V, n = [], len(L)
    for off, y in rings:
        r = mid + (L - mid) * 0.02 if off is None else L + out * off
        V.append(r * [1, 0, 1] + [0, y, 0])
    i = np.arange(n)
    j = np.roll(i, -1)
    T = np.concatenate([np.concatenate([np.stack([a * n + i, a * n + j, (a + 1) * n + i], 1), np.stack([a * n + j, (a + 1) * n + j, (a + 1) * n + i], 1)]) for a in range(len(rings) - 1)])
    V = np.concatenate(V)
    N = geom.vertex_normals(V, T)
    if (N[n * 2:n * 3] * out).sum() < 0:
        T = T[:, ::-1]
    return V, T


def _band(path, normal, along, width: float, thick: float):
    """A strap with rounded edges along `path`."""
    a = np.array([(-0.5, 0.0), (-0.46, 0.8), (-0.3, 1.0), (0.3, 1.0), (0.46, 0.8), (0.5, 0.0)])
    P = np.stack([path + along * width * u + normal * thick * v for u, v in a], axis=1)
    n, k = P.shape[:2]
    i, j = np.meshgrid(np.arange(n - 1), np.arange(k - 1), indexing="ij")
    p = (i * k + j).ravel()
    T = np.concatenate([np.stack([p, p + 1, p + k], 1), np.stack([p + 1, p + k + 1, p + k], 1)])
    V = P.reshape(-1, 3)
    if (geom.vertex_normals(V, T) * np.repeat(normal, k, axis=0)).sum() < 0:
        T = T[:, ::-1]
    return V, T


def _over(ctx, z: float, tilt: float, lift: float, floor: float, y0: float = 0.02, n: int = 34):
    """A line over the foot from floor to floor in the plane through (y0, z)
    leaning back by `tilt`, `lift` off the skin, spanning toes as a strap does."""
    P = ctx.P0[np.unique(ctx.group_tris("body"))]
    P = P[(P[:, 0] > 0.01) & (P[:, 1] < 0.2)]
    plane = P[:, 2] - z + (P[:, 1] - y0) * tilt
    q = P[np.abs(plane) < 0.011][:, :2]
    from scipy.spatial import ConvexHull

    h = q[ConvexHull(q).vertices]
    mid = np.array([(h[:, 0].min() + h[:, 0].max()) / 2, 0.012])
    th = np.linspace(-1.95, 1.95, n)
    D = np.stack([np.sin(th), np.cos(th)], axis=1)
    m = np.roll(h, -1, axis=0) - h
    nr = geom.unit(np.stack([m[:, 1], -m[:, 0]], axis=1))
    with np.errstate(divide="ignore", invalid="ignore"):
        t = np.einsum("ij,ij->i", nr, h - mid) / (D @ nr.T)
    r = np.where(t > 0, t, np.inf).min(axis=1)
    r = ndi.gaussian_filter1d(r, 1.0, mode="nearest") + lift
    X = mid + D * r[:, None]
    X[:, 1] = np.maximum(X[:, 1], floor)
    path = np.stack([X[:, 0], X[:, 1], z - (X[:, 1] - y0) * tilt], axis=1)
    normal = geom.unit(np.stack([D[:, 0], D[:, 1], tilt * D[:, 1]], axis=1))
    tangent = np.gradient(path, axis=0)
    return path, normal, geom.unit(np.cross(tangent, normal))


def _collect(pieces):
    V, T, C, n = [], [], [], 0
    for (v, t), color in pieces:
        V.append(v)
        T.append(np.asarray(t) + n)
        C.append(np.broadcast_to(color, (len(v), 4)).astype(float))
        n += len(v)
    return np.concatenate(V), np.concatenate(T), np.concatenate(C)


LEATHER, SOLE = (1, 1, 1, 1), (1, 1, 1, 0)


def sandals(ctx):
    """Two straps over the toes, one round the ankle, and a footbed."""
    L, out = _hull(ctx, 0.03)
    z0, z1 = L[:, 2].min(), L[:, 2].max()
    at = lambda f: z0 + (z1 - z0) * f
    pieces = [(_slab(L, out, 0.006, 0.001, -0.009), LEATHER), (_slab(L, out, 0.0075, -0.009, -0.021), SOLE)]
    for f, width in ((0.76, 0.024), (0.63, 0.022)):
        pieces.append((_band(*_over(ctx, at(f), 0.25, 0.0012, -0.004), width, 0.0022), LEATHER))
    # round the ankle, above the heel
    P = ctx.P0[np.unique(ctx.group_tris("body"))]
    P = P[(P[:, 0] > 0.01) & (np.abs(P[:, 1] - 0.088) < 0.008)][:, [0, 2]]
    from scipy.spatial import ConvexHull

    ring = P[ConvexHull(P).vertices]
    ring = np.stack([ring[:, 0], np.full(len(ring), 0.088), ring[:, 1]], axis=1)
    R, _ = resample(ring, 49)
    N = geom.unit((R - R.mean(axis=0)) * [1, 0, 1])
    R = R + N * 0.0015 - [0, 1, 0] * (0.010 * (R[:, 2:] - R[:, 2].mean()) / np.ptp(R[:, 2]))
    pieces.append((_band(R, N, np.tile([0.0, 1.0, 0.0], (len(R), 1)), 0.012, 0.0022), LEATHER))
    # the counter that holds the ankle strap to the sole
    for side in (1, -1):
        i = np.argmax(R[:, 0] * side - np.abs(R[:, 2] - R[:, 2].mean()) * 0.5)
        k = np.linspace(0, 1, 9)[:, None]
        j = np.argmin(np.abs(L[:, 2] - R[i, 2]) + (L[:, 0] * side < L[:, 0].mean() * side) * 9)
        foot = L[j] * [1, 0, 1] + out[j] * 0.002 + [0, -0.003, 0]
        path = R[i] * k + foot * (1 - k) + np.array([side * 0.004, 0, 0]) * np.sin(np.pi * k)
        nor = np.tile([float(side), 0.0, 0.0], (9, 1))
        pieces.append((_band(path, nor, np.tile([0.0, 0.0, 1.0], (9, 1)), 0.013, 0.0022), LEATHER))
    return *_collect(pieces), np.zeros((0, 3))


def pumps(ctx):
    """A ballet flat: low round the foot, open over the instep, a thin sole."""
    L, out = _hull(ctx, 0.035, 120)
    z0, z1 = L[:, 2].min(), L[:, 2].max()
    f = (L[:, 2] - z0) / (z1 - z0)
    n, rows = len(L), 12
    # the topline: a cup at the heel, low at the sides, closing over the toes
    side = 0.030 + 0.020 * _smooth((0.16 - f) / 0.16)
    foot = geom.TriMesh(ctx.P0, ctx.group_tris("body")[(ctx.P0[ctx.group_tris("body")][:, :, 0].min(axis=1) > 0.005)])
    mid = np.array([L[:, 0].mean(), 0.0, 0.0])
    throat = z0 + (z1 - z0) * 0.74
    rings = []
    for r in np.linspace(0, 1, rows):
        toe = _smooth((f - 0.62) / 0.2)
        # toward the throat line over the toes, straight up elsewhere
        centre = np.stack([np.full(n, mid[0]) + (L[:, 0] - mid[0]) * 0.55, 0 * f, np.minimum(L[:, 2], throat)], axis=1)
        flat = L * [1, 0, 1] + out * 0.003
        in_ = flat + (centre - flat) * (r ** 1.6 * toe)[:, None]
        rings.append(np.stack([in_[:, 0], side * r * (1 - toe) + toe * 0.030 * np.sin(r * np.pi / 2), in_[:, 2]], axis=1))
    V = np.stack(rings)
    # over the skin wherever that is higher, and drawn in to it at the sides
    flat = V.reshape(-1, 3)
    for _ in range(4):
        t, _, q = foot.closest(flat, k=12)
        nor = geom.unit(geom.face_normals(foot.P, foot.tris[t]))
        depth = np.einsum("ij,ij->i", flat - q, nor)
        flat = flat + nor * np.clip(0.0036 - depth, 0, 0.014)[:, None] - nor * (np.clip(depth - 0.0046, 0, 0.02) * np.repeat(np.linspace(0, 1, rows) ** 2, n))[:, None] * 0.6
        flat = flat.reshape(rows, n, 3)
        for k in range(3):
            flat[1:, :, k] = ndi.gaussian_filter1d(flat[1:, :, k], 1.3, axis=1, mode="wrap")
        flat = flat.reshape(-1, 3)
    V = flat.reshape(rows, n, 3)
    # rolled topline and the lining below it
    edge = V[-1]
    inward = geom.unit(edge.mean(axis=0) * [1, 0, 1] - edge * [1, 0, 1])
    more = [edge + inward * 0.0010 + [0, 0.0010, 0], edge + inward * 0.0022 + [0, 0.0003, 0], edge + inward * 0.0028 - [0, 0.006, 0]]
    V = np.concatenate([V, np.stack(more)])
    R = len(V)
    i, j = np.meshgrid(np.arange(R - 1), np.arange(n), indexing="ij")
    p, q, a, b = (i * n + j).ravel(), (i * n + (j + 1) % n).ravel(), ((i + 1) * n + j).ravel(), ((i + 1) * n + (j + 1) % n).ravel()
    T = np.concatenate([np.stack([p, q, a], 1), np.stack([q, b, a], 1)])
    V = V.reshape(-1, 3)
    if (geom.vertex_normals(V, T)[n * 3:n * 4] * out).sum() < 0:
        T = T[:, ::-1]
    heel = L[:, 2] < z0 + 0.055
    H = L[heel] - [0, 0, 0]
    c = H.mean(axis=0)
    pad, _ = resample(H[np.argsort(np.arctan2(H[:, 0] - c[0], H[:, 2] - c[2]))], 41)
    pad = pad[:-1]
    po = geom.unit((pad - pad.mean(axis=0)) * [1, 0, 1])
    pieces = [((V, T), LEATHER), (_slab(L, out, 0.0045, 0.001, -0.005), SOLE), (_slab(pad, po, 0.003, -0.005, -0.012), SOLE)]
    return *_collect(pieces), edge


SIMPLE = {"sandals": (sandals, "Sandals", "#4A3527"), "pumps": (pumps, "Ballet flats", "#2B2019")}


def simple_part(ctx, name: str) -> Part:
    make, label, trim = SIMPLE[name]
    V, T, C, opening = make(ctx)
    n = len(V)
    mirror = np.concatenate([V, V * [-1, 1, 1]])
    names = ctx.rig.names
    J = np.zeros((2 * n, 4), dtype=np.uint8)
    J[:, 0] = np.where(np.arange(2 * n) >= n, names.index("foot_r"), names.index("foot_l"))
    weights = np.tile(np.array([1, 0, 0, 0], dtype=np.float32), (2 * n, 1))
    return Part(
        name=f"G_{name}", positions=mirror, tris=np.concatenate([T, T[:, ::-1] + n]), uvs=np.full((2 * n, 2), 0.5), colors=np.tile(C, (2, 1)),
        material=Material("Shoe_" + name, color=(0.55, 0.57, 0.62, 1), roughness=0.45, double_sided=True, role="cloth"),
        kind="garment", bind_surface="body", visible=False, skin_weights=(J, weights),
        meta={"id": name, "slot": "shoes", "label": label, "layer": 2, "offset": "world", "sole": round(float(-V[:, 1].min()), 4),
              "stiff": [0.055, 0.11], "detail": {"map": "shoe_plain", "trim": trim, "trimRoughness": 0.6},
              "hides": hidden(ctx, opening, 0.005) if len(opening) else []},
    )


def footwear_parts(ctx) -> list[Part]:
    out = [simple_part(ctx, name) for name in SIMPLE]
    names = ctx.rig.names
    for name, spec in SHOES.items():
        s = _shoe(ctx, name)
        V = np.concatenate([s["V"], s["V"] * [-1, 1, 1]])
        n = len(s["V"])
        # a shoe is stiff: all of it goes with the foot, a boot's shaft with the shin
        shin = _smooth((V[:, 1] - 0.085) / 0.07)
        side = (np.arange(2 * n) >= n).astype(int)
        J = np.zeros((2 * n, 4), dtype=np.uint8)
        J[:, 0] = np.array([names.index("foot_l"), names.index("foot_r")])[side]
        J[:, 1] = np.where(shin > 0, np.array([names.index("calf_l"), names.index("calf_r")])[side], 0)
        weights = np.stack([1 - shin, shin, 0 * shin, 0 * shin], axis=1).astype(np.float32)
        out.append(Part(
            name=f"G_{name}", positions=V, tris=np.concatenate([s["T"], s["T"][:, ::-1] + n]),
            uvs=np.tile(s["uv"], (2, 1)), colors=np.tile(s["color"], (2, 1)),
            weld=np.concatenate([s["weld"], s["weld"] + s["weld"].max() + 1]),
            material=Material("Shoe_" + name, color=(0.55, 0.57, 0.62, 1), roughness=spec["roughness"], double_sided=True, role="cloth"),
            kind="garment", bind_surface="body", visible=False, skin_weights=(J, weights),
            meta={"id": name, "slot": "shoes", "label": spec["label"], "layer": 2, "offset": "world",
                  "sole": round(float(-V[:, 1].min()), 4), "stiff": [0.055, 0.11],
                  "detail": {"map": f"shoe_{name}", "trim": spec["trim"], "trimRoughness": spec["trimRoughness"]},
                  "hides": hidden(ctx, s["opening"])},
        ))
    return out
