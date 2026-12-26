"""Wardrobe accessories: hats, sunglasses, scarf, necklace, belt, bags, watch.

These are things a person owns and tries on, so they are garment parts (their
own material, tinted per item), unlike the glasses and earrings in `extras.py`
that are part of how the character looks.

Straps, belts and chains are *taut loops*: the convex hull of a slice through
the torso, which is the path a tight strap really takes - it bridges the small
of the back and the gap between the breasts instead of following the skin.

Two hints tell the runtime how to finish the job once it knows the outfit:

* ``fit`` - lift the piece over the cloth under it: ``"all"`` over every layer,
  ``"open"`` over every layer but a coat hanging open (a scarf falls inside the
  lapels), ``"inner"`` never over outerwear (a belt, a necklace).
* ``loose`` - this many leading vertices stay where they are (a scarf's loops
  sit on the neck whatever the shoulders wear).
* ``out`` - the way a bag, or anything with ``loose`` loops, is pushed off the
  body as clothes get thicker.
* ``crown: [columns, stride, top row, rim row]`` - the grid of a hat's crown,
  which presses the hair down instead of letting it poke through.
"""
from __future__ import annotations

import numpy as np
from scipy.spatial import ConvexHull

from . import geom
from .cloth import Cloth, planar_uv
from .garments import ARM_BONES
from .hair import DEG, Head, _grid_tris, _smooth
from .parts import Material, Part


class Piece:
    """Vertices, triangles, tint, and the point each vertex hangs from."""

    def __init__(self, V, T, tint=1.0, anchor=None):
        self.V = np.asarray(V, dtype=float)
        self.T = np.asarray(T, dtype=np.int64)
        self.tint = np.broadcast_to(np.asarray(tint, dtype=float), (len(self.V),)).copy()
        self.anchor = self.V if anchor is None else np.broadcast_to(np.asarray(anchor, dtype=float), self.V.shape).copy()


def join(pieces: list[Piece]) -> Piece:
    base, tris = 0, []
    for p in pieces:
        tris.append(p.T + base)
        base += len(p.V)
    return Piece(np.concatenate([p.V for p in pieces]), np.concatenate(tris),
                 np.concatenate([p.tint for p in pieces]), np.concatenate([p.anchor for p in pieces]))


def outward(p: Piece) -> Piece:
    """Closed pieces only: flip the winding if it is inside out."""
    if geom.signed_volume(p.V, p.T) < 0:
        p.T = p.T[:, [0, 2, 1]]
    return p


def rounded_box(center, axes, size, power=5.0, n=9, tint=1.0, anchor=None, taper=0.0) -> Piece:
    """A box with soft edges. `axes` are three unit vectors (w, h, d); `taper`
    narrows the top."""
    g = np.sin(np.linspace(-1, 1, n) * np.pi / 2)
    a, b = np.meshgrid(g, g, indexing="ij")
    one = np.ones_like(a)
    V, T, base = [], [], 0
    for ax in range(3):
        for s in (1.0, -1.0):
            f = [a, b]
            f.insert(ax, s * one)
            V.append(np.stack(f, axis=-1).reshape(-1, 3))
            T.append(_grid_tris(n, n, False, base=base, flip=(s > 0) == (ax == 1)))
            base += n * n
    V, T = np.concatenate(V), np.concatenate(T)
    V = V / (np.abs(V) ** power).sum(axis=1)[:, None] ** (1 / power)
    _, first, inv = np.unique(np.round(V, 6), axis=0, return_index=True, return_inverse=True)
    V, T = V[first], inv.reshape(-1)[T]
    V[:, 0] *= 1 - taper * (V[:, 1] + 1) / 2
    P = np.asarray(center) + (V * (np.asarray(size) / 2)) @ np.asarray(axes)
    return outward(Piece(P, T, tint, center if anchor is None else anchor))


def sweep(path, normal, width, thick, closed=False, n=12, tint=1.0, power=4.0) -> Piece:
    """Sweep a flat (or, with power=2, round) section along `path`. `normal`
    is the direction of the strap's width at each point."""
    path = np.asarray(path, dtype=float)
    k = len(path)
    if closed:
        tang = np.roll(path, -1, axis=0) - np.roll(path, 1, axis=0)
    else:
        tang = np.gradient(path, axis=0)
    tang = geom.unit(tang)
    w = np.broadcast_to(np.asarray(normal, dtype=float), path.shape)
    w = geom.unit(w - (w * tang).sum(axis=1)[:, None] * tang)
    out = np.cross(tang, w)
    a = np.arange(n) * 2 * np.pi / n
    c, s = np.cos(a), np.sin(a)
    r = (np.abs(c) ** power + np.abs(s) ** power) ** (-1 / power)
    width = np.broadcast_to(np.asarray(width, dtype=float), (k,))
    thick = np.broadcast_to(np.asarray(thick, dtype=float), (k,))
    V = (path[:, None] + (r * c)[None, :, None] * w[:, None] * width[:, None, None] / 2
         + (r * s)[None, :, None] * out[:, None] * thick[:, None, None] / 2)
    T = []
    for i in range(k if closed else k - 1):
        i1 = (i + 1) % k
        for j in range(n):
            j1 = (j + 1) % n
            T += [(i * n + j, i1 * n + j, i * n + j1), (i * n + j1, i1 * n + j, i1 * n + j1)]
    V = V.reshape(-1, 3)
    anchor = np.repeat(path, n, axis=0)
    tint = np.repeat(np.broadcast_to(np.asarray(tint, dtype=float), (k,)), n)
    if not closed:
        for end, ring in ((0, 0), (k - 1, (k - 1) * n)):
            tip = len(V)
            V = np.concatenate([V, path[[end]]])
            anchor = np.concatenate([anchor, path[[end]]])
            tint = np.concatenate([tint, tint[[ring]]])
            T += [(ring + j, ring + (j + 1) % n, tip) if end else (ring + (j + 1) % n, ring + j, tip) for j in range(n)]
    return outward(Piece(V, T, tint, anchor))


class Figure:
    """The neutral body without its arms, ready to be sliced."""

    def __init__(self, ctx):
        self.ctx = ctx
        self.head = Head(ctx)
        names = ctx.rig.names
        is_arm = np.array([n.startswith(ARM_BONES) for n in names])
        tris = ctx.group_tris("body")
        dom = ctx.rig.dominant
        self.torso = tris[~is_arm[dom[tris]].any(axis=1)]
        self.arm_l = tris[np.isin(dom[tris], [i for i, n in enumerate(names) if n in ("lowerarm_l", "hand_l")]).all(axis=1)]
        self.P = ctx.P0

    def slice(self, tris, point, normal):
        point, normal = np.asarray(point, float), geom.unit(np.asarray(normal, float))
        d = (self.P - point) @ normal
        out = []
        for a, b in ((0, 1), (1, 2), (2, 0)):
            i, j = tris[:, a], tris[:, b]
            m = (d[i] > 0) != (d[j] > 0)
            i, j = i[m], j[m]
            t = d[i] / (d[i] - d[j])
            out.append(self.P[i] + (self.P[j] - self.P[i]) * t[:, None])
        return np.concatenate(out)

    def loop(self, point, normal, offset, keep=None, step=0.012, tris=None, extra=None):
        """Closed taut path round the slice, `offset` off the skin."""
        normal = geom.unit(np.asarray(normal, float))
        pts = self.slice(self.torso if tris is None else tris, point, normal)
        if keep is not None:
            pts = pts[keep(pts)]
        if extra is not None:
            pts = np.concatenate([pts, np.atleast_2d(extra)])
        e1 = geom.unit(np.cross(normal, [0.0, 1.0, 0.0] if abs(normal[1]) < 0.9 else [0.0, 0.0, 1.0]))
        e2 = np.cross(normal, e1)
        q = np.stack([(pts - point) @ e1, (pts - point) @ e2], axis=1)
        q = q[ConvexHull(q).vertices]
        ring = np.concatenate([q, q[:1]])
        s = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(ring, axis=0), axis=1))])
        n = max(12, int(s[-1] / step))
        u = np.arange(n) * s[-1] / n
        r = np.stack([np.interp(u, s, ring[:, k]) for k in range(2)], axis=1)
        for _ in range(3):
            r = (np.roll(r, 1, axis=0) + 2 * r + np.roll(r, -1, axis=0)) / 4
        t = np.roll(r, -1, axis=0) - np.roll(r, 1, axis=0)
        r = r + geom.unit(np.stack([t[:, 1], -t[:, 0]], axis=1)) * offset
        return np.asarray(point) + r[:, :1] * e1 + r[:, 1:] * e2

    @staticmethod
    def arc(ring, start, stop, via):
        """The part of a closed ring from near `start` to near `stop` past `via`."""
        near = lambda p: int(np.argmin(np.linalg.norm(ring - np.asarray(p), axis=1)))
        i, j, v = near(start), near(stop), near(via)
        n = len(ring)
        fwd = [(i + k) % n for k in range((j - i) % n + 1)]
        if v not in fwd:
            fwd = [(i - k) % n for k in range((i - j) % n + 1)]
        return ring[fwd]


# --------------------------------------------------------------------------
# head
# --------------------------------------------------------------------------
def _edge(front, side, back):
    """Elevation of a hat's edge for each azimuth, in radians."""
    def f(th):
        c = np.cos(th)
        return np.where(c > 0, side + (front - side) * c ** 2, side + (back - side) * c ** 2) * DEG
    return f


def _shell(h: Head, edge, thick, ears, n_th=96, n_s=26, tint=None):
    """A crown from the top of the head to `edge`, with its rim turned under."""
    th = np.arange(n_th) * 2 * np.pi / n_th
    s = np.linspace(0, 1, n_s)
    TH, S = np.meshgrid(th, s, indexing="ij")
    PH = 90 * DEG - S * (90 * DEG - edge(TH))
    R = h.radius(TH, PH, last=ears) + thick(TH, S)
    V = h.point(TH, PH, R)
    rim_ph = edge(th) + 1.5 * DEG
    rim = h.point(th, rim_ph, h.radius(th, rim_ph, last=ears) + 0.003)
    V = np.concatenate([V, rim[:, None]], axis=1)
    L = np.ones_like(TH) if tint is None else tint(TH, S)
    L = np.concatenate([L, L[:, -1:] * 0.6], axis=1)
    return Piece(V.reshape(-1, 3), _grid_tris(n_th, n_s + 1, True, flip=True), L.reshape(-1))


def beanie(f: Figure) -> tuple[Piece, dict]:
    cuff = 0.74

    def thick(TH, S):
        slouch = 0.014 * (1 - _smooth(S / 0.8))
        roll = 0.007 * _smooth((S - cuff) / 0.03) * np.sqrt(np.clip(1 - ((S - 0.87) / 0.135) ** 2, 0.05, 1))
        return 0.011 + slouch + roll + 0.0008 * np.sin(44 * TH) * _smooth(S / 0.3)

    def tint(TH, S):
        rib = 1 - 0.12 * (0.5 - 0.5 * np.sin(44 * TH)) * _smooth(S / 0.3)
        return rib * (1 - 0.3 * np.exp(-(((S - cuff) / 0.018) ** 2)))

    p = _shell(f.head, _edge(27, 1, -20), thick, ears=True, n_th=176, n_s=34, tint=tint)
    return p, {"crown": [176, 35, 0, 33]}


def cap(f: Figure) -> tuple[Piece, dict]:
    h, edge = f.head, _edge(33, 15, 2)

    def thick(TH, S):
        # A cap's front panels stand up; the skull behind them slopes away.
        stand = 0.014 * np.clip(np.cos(TH), 0, 1) * np.sin(np.pi * np.clip(S, 0, 1)) ** 0.8
        return 0.012 + 0.006 * (1 - S) + stand

    def tint(TH, S):
        seam = np.abs(((TH / (np.pi / 3) + 0.5) % 1) - 0.5)
        return 1 - 0.25 * np.exp(-((seam / 0.035) ** 2)) * _smooth(S / 0.1)

    crown = _shell(h, edge, thick, ears=False, n_th=120, n_s=24, tint=tint)
    half = 64 * DEG
    th = np.linspace(-half, half, 41)
    k = np.linspace(0, 1, 9)
    ph = edge(th) + 1.0 * DEG
    root = h.point(th, ph, h.radius(th, ph) + 0.011)
    reach = 0.074 * np.sqrt(np.clip(1 - (th / half) ** 2, 0, 1)) ** 0.8
    bill = np.repeat(root[:, None], 9, axis=1)
    bill[..., 2] += reach[:, None] * k
    bill[..., 1] -= reach[:, None] * (0.20 * k + 0.16 * k ** 2) + 0.012 * k * (th[:, None] / half) ** 2
    under = bill.copy()
    under[..., 1] -= 0.0035
    shade = np.broadcast_to(np.where(k > 0.95, 0.8, 1.0), (41, 9)).reshape(-1)
    top = Piece(bill.reshape(-1, 3), _grid_tris(41, 9, False, flip=False), shade, np.repeat(root, 9, axis=0))
    bottom = Piece(under.reshape(-1, 3), _grid_tris(41, 9, False, flip=True), 0.6, np.repeat(root, 9, axis=0))
    lip = np.stack([bill[:, -1], under[:, -1]], axis=1)
    edge_strip = Piece(lip.reshape(-1, 3), _grid_tris(41, 2, False), 0.75, np.repeat(root, 2, axis=0))
    button = h.point(0.0, 90 * DEG, h.radius(0.0, 90 * DEG) + 0.0185)
    knob = rounded_box(button, np.eye(3), (0.013, 0.008, 0.013), power=2, n=6, tint=0.85)
    return join([crown, top, bottom, edge_strip, knob]), {"crown": [120, 25, 0, 23]}


def brim_hat(f: Figure) -> tuple[Piece, dict]:
    h, edge = f.head, _edge(27, 13, 3)
    n_th = 96
    th = np.arange(n_th) * 2 * np.pi / n_th
    ph = edge(th)
    base = h.point(th, ph, h.radius(th, ph) + 0.013)
    for _ in range(40):          # felt keeps an even oval; the skull does not
        base = (np.roll(base, 1, axis=0) + 2 * base + np.roll(base, -1, axis=0)) / 4
    axis = base.mean(axis=0)
    top = h.top + 0.042
    # crown: straight sides, rounded shoulder, a dent along the middle
    prof = [(0, 1.0), (0.12, 0.99), (0.3, 0.97), (0.5, 0.945), (0.68, 0.915), (0.82, 0.87), (0.92, 0.79),
            (0.98, 0.66), (1.0, 0.5), (0.99, 0.33), (0.975, 0.16), (0.97, 0.0)]
    rings, tint = [], []
    for v, a in prof:
        r = axis + (base - axis) * a
        r[:, 1] = base[:, 1] + (top - base[:, 1]) * v
        dent = 0.014 * np.exp(-((r[:, 0] / 0.028) ** 2)) * _smooth((v - 0.8) / 0.2)
        r[:, 1] -= dent
        rings.append(r)
        tint.append(np.full(n_th, 0.45 if v < 0.25 else 1.0))
    crown = Piece(np.stack(rings, axis=1).reshape(-1, 3), _grid_tris(n_th, len(prof), True), np.stack(tint, axis=1).reshape(-1))
    # brim
    k = np.linspace(0, 1, 8)
    d = base - axis
    d[:, 1] = 0
    d = geom.unit(d)
    brim = base[:, None] + d[:, None] * (0.066 * k)[None, :, None]
    brim[..., 1] += 0.012 * k ** 2 * np.abs(np.sin(th))[:, None] - 0.012 * k ** 2 * np.clip(np.cos(th), 0, 1)[:, None]
    hold = h.point(th, ph + 8 * DEG, h.radius(th, ph + 8 * DEG))   # the scalp, not an ear, carries the brim
    under = brim.copy()
    under[..., 1] -= 0.003
    lip = np.stack([brim[:, -1], under[:, -1]], axis=1)
    return join([
        crown,
        Piece(brim.reshape(-1, 3), _grid_tris(n_th, 8, True, flip=True), 1.0, np.repeat(hold, 8, axis=0)),
        Piece(under.reshape(-1, 3), _grid_tris(n_th, 8, True), 0.65, np.repeat(hold, 8, axis=0)),
        Piece(lip.reshape(-1, 3), _grid_tris(n_th, 2, True, flip=True), 0.8, np.repeat(hold, 2, axis=0)),
    ]), {"crown": [n_th, len(prof), len(prof) - 1, 0]}


def sunglasses(f: Figure) -> tuple[Piece, dict]:
    ctx = f.ctx
    b = ctx.mh.base
    head = ctx.surface("head")
    hv = head.P[np.unique(head.tris)]
    pieces, inner = [], {}
    for side, sg in (("l", 1.0), ("r", -1.0)):
        ev = ctx.P0[b.group_verts(f"helper-{side}-eye")]
        c = ev.mean(axis=0)
        r = float(np.linalg.norm(ev - c, axis=1).mean())
        centre = np.array([c[0] + sg * 0.004, c[1] - 0.003, c[2] + r + 0.014])
        a = np.arange(40) * 2 * np.pi / 40
        sq = (np.abs(np.cos(a)) ** 2.8 + np.abs(np.sin(a)) ** 2.8) ** (-1 / 2.8)
        rx, ry = 1.78 * r, 1.46 * r

        def at(scale, centre=centre, sq=sq, a=a, rx=rx, ry=ry, sg=sg):
            x = rx * sq * np.cos(a) * scale
            # the frame wraps back round the face toward the temple
            z = -0.010 * np.clip(x * sg / rx, 0, 2) ** 2
            return centre + np.stack([x, ry * sq * np.sin(a) * scale, z], axis=1)

        pieces.append(sweep(at(1.0), [0, 0, 1], 0.0045, 0.0042, closed=True, n=8, tint=1.0, power=2.5))
        disc = np.stack([at(s) + np.array([0, 0, 0.0015 * (1 - s)]) for s in (0.0, 0.35, 0.7, 1.0)], axis=1)
        pieces.append(Piece(disc.reshape(-1, 3), _grid_tris(40, 4, True, flip=True), 0.16))
        hinge = centre + np.array([sg * rx * 1.0, 0.007, -0.010])
        ear = hv[hv[:, 0] * sg > 0.07]
        top = ear[np.argmax(ear[:, 1])]
        tip = np.array([sg * (abs(top[0]) + 0.004), top[1] + 0.004, top[2] - 0.012])
        k = np.linspace(0, 1, 10)[:, None]
        arm = hinge + (tip - hinge) * k
        arm[:, 0] += sg * 0.006 * np.sin(np.pi * k[:, 0])
        pieces.append(sweep(arm, [0, 1, 0], np.linspace(0.007, 0.0035, 10), 0.003, n=8))
        inner[side] = centre + np.array([-sg * rx * 0.98, 0.004, 0.0])
    k = np.linspace(0, 1, 8)[:, None]
    bridge = inner["l"] + (inner["r"] - inner["l"]) * k
    bridge[:, 1] += 0.004 * np.sin(np.pi * k[:, 0])
    pieces.append(sweep(bridge, [0, 1, 0], 0.0045, 0.0035, n=8))
    p = join(pieces)
    p.anchor = p.V
    return p, {}


# --------------------------------------------------------------------------
# neck, waist, wrist
# --------------------------------------------------------------------------
def scarf(f: Figure) -> tuple[Piece, dict]:
    neck = f.ctx.joint("neck_01")
    y = float(neck[1]) + 0.018
    pieces = []
    for dy, tilt, off, w in ((0.0, 0.34, 0.020, 0.050), (0.026, 0.22, 0.017, 0.046)):
        centre = np.array([0.0, y + dy, neck[2]])
        ring = f.loop(centre, [0, 1, tilt], off, keep=lambda p: np.abs(p[:, 0]) < 0.075, step=0.011)
        a = np.linspace(0, 2 * np.pi, len(ring), endpoint=False)
        fold = 1 + 0.10 * np.sin(7 * a + 20 * dy) + 0.06 * np.sin(13 * a)
        pieces.append(sweep(ring, [0, 1, tilt], w * fold, 0.032 * fold[::-1], closed=True, n=14, power=2.2,
                            tint=0.92 + 0.08 * np.sin(9 * a)))
    loops = sum(len(p.V) for p in pieces)
    for x, low, lift in ((0.030, 1.03, 0.013), (-0.034, 1.13, 0.010)):
        front = f.loop([x, 1.2, 0], [1, 0, 0], lift, keep=lambda p: (p[:, 1] > 0.9) & (p[:, 1] < y + 0.02), step=0.014)
        front = front[(front[:, 2] > float(neck[2]) + 0.045) & (front[:, 1] > low) & (front[:, 1] < y - 0.012)]
        front = front[np.argsort(-front[:, 1])]
        k = np.linspace(0, 1, len(front))
        front[:, 0] += 0.018 * np.sign(x) * k
        stripe = np.where((front[:, 1] < low + 0.07) & (front[:, 1] > low + 0.035), 0.55, 1.0)
        pieces.append(sweep(front, [1, 0, 0], 0.062 + 0.026 * k, 0.012, n=14, tint=stripe))
    return join(pieces), {"fit": "open", "loose": loops, "out": [0, 0.25, 0.968]}


def necklace(f: Figure) -> tuple[Piece, dict]:
    neck = f.ctx.joint("neck_01")
    centre = np.array([0.0, float(neck[1]) + 0.005, neck[2]])
    normal = geom.unit(np.array([0.0, 1.0, 0.85]))
    ring = f.loop(centre, normal, 0.0035, keep=lambda p: np.abs(p[:, 0]) < 0.085, step=0.007)
    low = ring[np.argmin(ring[:, 1])]
    chain = sweep(ring, normal, 0.0034, 0.0034, closed=True, n=6, power=2)
    drop = low + np.array([0, -0.010, 0.002])
    pendant = rounded_box(drop, np.eye(3), (0.015, 0.019, 0.006), power=2, n=8, anchor=low)
    return join([chain, pendant]), {"fit": "inner", "metal": True}


def belt(f: Figure) -> tuple[Piece, dict]:
    y = 0.612 * f.ctx.basis.metrics.stature
    centre = np.array([0.0, y, 0.0])
    ring = f.loop(centre, [0, 1, 0.06], 0.006)
    strap = sweep(ring, [0, 1, 0.06], 0.036, 0.005, closed=True, n=12, power=6)
    mid = ring[np.argmax(ring[:, 2] - 4 * np.abs(ring[:, 0]))]
    axes = np.eye(3)
    p = mid + np.array([0, 0, 0.003])
    frame = [rounded_box(p + o, axes, s, power=6, n=5, tint=0.55, anchor=mid) for o, s in (
        (np.array([0, 0.021, 0]), (0.050, 0.007, 0.007)), (np.array([0, -0.021, 0]), (0.050, 0.007, 0.007)),
        (np.array([0.0225, 0, 0]), (0.007, 0.049, 0.007)), (np.array([-0.0225, 0, 0]), (0.007, 0.049, 0.007)),
        (np.array([0.008, 0, 0.001]), (0.034, 0.005, 0.006)))]
    return join([strap, *frame]), {"fit": "inner"}


def watch(f: Figure) -> tuple[Piece, dict]:
    a, b = f.ctx.joint("lowerarm_l"), f.ctx.joint("hand_l")
    axis = geom.unit(b - a)
    centre = a + (b - a) * 0.93
    ring = f.loop(centre, axis, 0.0025, tris=f.arm_l, step=0.006)
    centre = ring.mean(axis=0)
    band = sweep(ring, axis, 0.019, 0.0035, closed=True, n=10, power=5, tint=0.8)
    up = geom.unit(np.array([0.0, 1.0, 0.0]) - axis * axis[1])
    top = ring[np.argmax((ring - centre) @ up)]
    side = np.cross(axis, up)
    case = rounded_box(top + up * 0.003, np.stack([side, up, axis]), (0.034, 0.010, 0.034), power=2.6, n=9, anchor=top)
    face = rounded_box(top + up * 0.0066, np.stack([side, up, axis]), (0.027, 0.004, 0.027), power=2.6, n=8, tint=0.25, anchor=top)
    return join([band, case, face]), {}


# --------------------------------------------------------------------------
# bags
# --------------------------------------------------------------------------
def tote(f: Figure) -> tuple[Piece, dict]:
    """On the left shoulder, hanging at the hip a little behind the arm."""
    hip = f.loop([0, 0.90, 0], [0, 1, 0], 0.0)
    side = hip[np.argmax(hip[:, 0])]
    z = float(side[2]) - 0.035
    w, h, d = 0.34, 0.33, 0.10
    top_y = 0.985
    centre = np.array([side[0] + d / 2 + 0.006, top_y - h / 2, z])
    axes = np.array([[0, 0, 1.0], [0, 1.0, 0], [1.0, 0, 0]])
    bag = rounded_box(centre, axes, (w, h, d), power=12, n=17, anchor=side, taper=-0.07)
    # canvas hangs full at the bottom and closes to a thin mouth
    up = (bag.V[:, 1] - centre[1]) / h + 0.5
    bag.V[:, 0] = side[0] + 0.006 + (bag.V[:, 0] - side[0] - 0.006) * (1.0 - 0.72 * _smooth(up))
    seam = np.abs(bag.V[:, 1] - (top_y - 0.03)) < 0.012
    bag.tint[seam] = 0.8
    shoulder = np.array([0.112, 1.36, 0.0])
    line = geom.unit(np.array([side[0] + 0.02, top_y, 0]) - shoulder)
    normal = np.array([line[1], -line[0], 0.0])
    ends = [np.array([side[0] + 0.02, top_y - 0.045, z + s * 0.095]) for s in (1, -1)]
    pieces = [bag]
    for shift in (0.0, 0.022):
        origin = shoulder - np.array([shift, 0, 0])
        ring = f.loop(origin, normal, 0.006, keep=lambda p: (p[:, 1] > top_y + 0.02) & (p[:, 1] < 1.42) & (p[:, 0] > 0.04),
                      extra=np.stack([e - normal * ((e - origin) @ normal) for e in ends]))
        crest = ring[np.argmax(ring[:, 1])]
        pieces.append(sweep(f.arc(ring, ends[0], ends[1], crest), normal, 0.018, 0.004, n=10, tint=0.85))
    return join(pieces), {"fit": "all", "out": [1, 0, 0]}


def crossbody(f: Figure) -> tuple[Piece, dict]:
    """Strap over the right shoulder, bag at the front of the left hip."""
    shoulder, low = np.array([-0.105, 1.36, 0.0]), np.array([0.155, 0.93, 0.0])
    line = geom.unit(low - shoulder)
    normal = np.array([line[1], -line[0], 0.0])
    ring = f.loop(shoulder, normal, 0.006, keep=lambda p: (p[:, 1] > 0.90))
    strap = sweep(ring, normal, 0.022, 0.004, closed=True, n=10, tint=0.8)
    front = ring[ring[:, 2] > 0.02]
    seat = front[np.argmin(np.abs(front[:, 1] - 0.975))]
    w, h, d = 0.215, 0.145, 0.06
    # faces forward and a little to the side, square to the hip it rests on
    out = geom.unit(np.array([0.42, 0.0, 1.0]))
    axes = np.stack([np.array([out[2], 0, -out[0]]), np.array([0, 1.0, 0]), out])
    centre = seat + out * (d / 2 + 0.004) + np.array([0, -0.055, 0])
    bag = rounded_box(centre, axes, (w, h, d), power=6, n=12, anchor=seat)
    flap = rounded_box(centre + out * 0.004 + np.array([0, 0.032, 0]), axes, (w * 1.02, h * 0.60, d), power=7, n=11, tint=0.86, anchor=seat)
    clasp = rounded_box(centre + out * (d / 2 + 0.005) + np.array([0, -0.004, 0]), axes, (0.028, 0.016, 0.006), power=4, n=6, tint=0.45, anchor=seat)
    return join([strap, bag, flap, clasp]), {"fit": "all", "out": [round(float(c), 4) for c in out]}


def backpack(f: Figure) -> tuple[Piece, dict]:
    chest = f.loop([0, 1.2, 0], [0, 1, 0], 0.0)
    back = chest[np.argmin(chest[:, 2] + 2 * np.abs(chest[:, 0]))]
    w, h, d = 0.285, 0.41, 0.125
    centre = np.array([0.0, 1.165, back[2] - d / 2 - 0.008])
    body = rounded_box(centre, np.eye(3), (w, h, d), power=4.5, n=13, anchor=back, taper=0.12)
    pocket = rounded_box(centre + np.array([0, -0.085, -d / 2 - 0.004]), np.eye(3), (w * 0.8, h * 0.44, 0.055), power=5, n=10, tint=0.86, anchor=back)
    pieces = [body, pocket]
    grab = np.array([[x, 1.165 + h / 2 - 0.012 + 0.034 * np.sin(np.pi * t), back[2] - 0.035]
                     for t, x in zip(np.linspace(0, 1, 9), np.linspace(-0.035, 0.035, 9))])
    handle = sweep(grab, [0, 0, 1], 0.014, 0.005, n=8, tint=0.7)
    handle.anchor[:] = back
    pieces.append(handle)
    slope = np.array([0.0, 0.18, -0.13])       # from the ribs down to the bag's foot
    under = f.loop([0, 1.085, 0.01], slope, 0.007)
    for sg in (1.0, -1.0):
        ring = f.loop([sg * 0.098, 1.2, 0], [1, 0, -0.02 * sg], 0.007, keep=lambda p: p[:, 1] > 1.05, step=0.012)
        crest = ring[np.argmax(ring[:, 1])]
        front = ring[ring[:, 2] > crest[2]]
        foot = front[np.argmin(np.abs((front - [0, 1.085, 0.01]) @ slope))]
        behind = ring[ring[:, 2] < crest[2]]
        rear = behind[np.argmin(np.abs(behind[:, 1] - 1.335))]
        side = under[np.argmax(under[:, 0] * sg)]
        end = np.array([sg * 0.10, 1.02, back[2]])
        lower = f.arc(under, foot, end, side)
        upper = np.concatenate([f.arc(ring, rear, foot, crest), lower[1:2]])
        lower = np.concatenate([lower, [[sg * 0.10, 1.02, back[2] - 0.03]]])
        pieces.append(sweep(upper, [1, 0, 0], 0.042, 0.009, n=12, tint=0.8))
        pieces.append(sweep(lower, slope, 0.022, 0.005, n=10, tint=0.7))
    return join(pieces), {"fit": "all", "out": [0, 0, -1]}


ACCESSORIES = {
    "beanie": (beanie, "Beanie", "head"),
    "cap": (cap, "Cap", "head"),
    "hat": (brim_hat, "Hat", "head"),
    "sunglasses": (sunglasses, "Sunglasses", "head"),
    "scarf": (scarf, "Scarf", "body"),
    "necklace": (necklace, "Necklace", "body"),
    "belt": (belt, "Belt", "body"),
    "watch": (watch, "Watch", "body"),
    "tote": (tote, "Tote bag", "body"),
    "crossbody": (crossbody, "Crossbody bag", "body"),
    "backpack": (backpack, "Backpack", "body"),
}


def wardrobe_accessory_parts(ctx) -> list[Part]:
    fig = Figure(ctx)
    out = []
    for name, (build, label, surface) in ACCESSORIES.items():
        p, meta = build(fig)
        metal = meta.pop("metal", False)
        if "crown" in meta:
            meta["centre"] = [round(float(c), 5) for c in fig.head.C]
        out.append(Part(
            name=f"G_{name}", positions=p.V, tris=p.T, uvs=planar_uv(Cloth(p.V, p.T, {})),
            colors=np.repeat(p.tint[:, None], 3, axis=1), anchors=p.anchor,
            material=Material("Metal", color=(0.8, 0.8, 0.8, 1), roughness=0.3, metallic=0.6, double_sided=True, role="cloth") if metal
            else Material("Accessory", color=(0.55, 0.57, 0.62, 1), roughness=0.7, double_sided=True, role="cloth"),
            kind="garment", bind_surface=surface, visible=False,
            meta={"id": name, "slot": "accessory", "label": label, "layer": 5, "offset": "world", "hides": [], **meta},
        ))
    return out
