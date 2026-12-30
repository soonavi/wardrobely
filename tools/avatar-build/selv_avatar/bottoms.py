"""Everything worn below the waist, and dresses.

Jeans, leggings and trousers start from the CC0 garments MakeHuman models on
this exact body; shorts are those trousers cut short; skirts are cut here. All
but the leggings are then hung once by the solver in `drape.py`, in the stance
the app shows, so their folds and breaks are the ones that body makes.

A garment here is one welded cloth plus a `Skin`: the render vertices, which
split where the UVs do. `bottom_details.py` paints in the same UVs.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import ConvexHull, cKDTree

from . import geom
from .cloth import Cloth, clip, push_out, smooth
from .drape import Collider, Stance, simulate, visibility
from .proxies import Proxy, cc0_folder, rounder
from .rig import blend_weights, share_legs

NAMES = ("leggings", "jeans", "trousers", "shorts", "skirt_mini", "skirt_midi", "skirt_maxi",
         "dress_mini", "dress_midi", "dress_maxi")


def smoothstep(a, b, x):
    x = np.clip((np.asarray(x, dtype=np.float64) - a) / (b - a), 0.0, 1.0)
    return x * x * (3 - 2 * x)


@dataclass
class Skin:
    """Render vertices of a welded cloth: which vertex each one is, and its UV."""
    of: np.ndarray
    tris: np.ndarray
    uv: np.ndarray

    @staticmethod
    def corners(T: np.ndarray, uv: np.ndarray) -> "Skin":
        """From per-corner UVs, (m, 3, 2)."""
        key = np.concatenate([T.reshape(-1, 1), np.round(uv.reshape(-1, 2) * 1e6)], axis=1).astype(np.int64)
        uniq, inv = np.unique(key, axis=0, return_inverse=True)
        return Skin(uniq[:, 0], inv.reshape(-1, 3), uniq[:, 1:] / 1e6)


# --------------------------------------------------------------------------
# patterns
# --------------------------------------------------------------------------
def panel(ctx, folder: str, levels: int, pick) -> tuple[Cloth, Skin]:
    """One connected piece of a MakeHuman outfit, rounded off and welded."""
    p = Proxy(ctx, cc0_folder(ctx.system, "clothes", folder))
    q, n = p.quads, len(p.V)
    e = np.concatenate([q[:, [k, (k + 1) % 4]] for k in range(4)])
    _, label = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    want = next(i for i in np.unique(label) if pick(p.V[label == i]))
    keep = label[q[:, 0]] == want
    used, inv = np.unique(q[keep], return_inverse=True)
    p.V, p.quads, p.quad_uvs = p.V[used], inv.reshape(-1, 4), p.quad_uvs[keep]
    for _ in range(levels):
        rounder(p)
    p.split()
    return Cloth(p.V, p.weld[p.tris]), Skin(p.weld, p.tris, p.uv)


def cut_short(c: Cloth, s: Skin, f: np.ndarray) -> tuple[Cloth, Skin]:
    """Keep where the per-vertex field f >= 0, UVs and all."""
    flat = clip(Cloth(c.V[s.of], s.tris, {"u": s.uv[:, 0], "v": s.uv[:, 1]}), f[s.of])
    _, first, of = np.unique(np.round(flat.V, 7), axis=0, return_index=True, return_inverse=True)
    of = of.ravel()
    return Cloth(flat.V[first], of[flat.T]), Skin(of, flat.T, np.stack([flat.attrs["u"], flat.attrs["v"]], axis=1))


def loops(T: np.ndarray) -> list[np.ndarray]:
    """Open edges as ordered loops, in the direction the triangles run."""
    e = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    key = np.sort(e, axis=1)
    _, inv, count = np.unique(key, axis=0, return_inverse=True, return_counts=True)
    follow = {int(a): int(b) for a, b in e[count[inv.ravel()] == 1]}
    out = []
    while follow:
        start = min(follow)
        loop, at = [start], follow.pop(start)
        while at != start and at in follow:
            loop.append(at)
            at = follow.pop(at)
        out.append(np.asarray(loop))
    return out


class Waist:
    """How far out the lower body reaches in each direction at each height:
    the hull a skirt falls from, never narrower lower down."""

    def __init__(self, P: np.ndarray, top: float, z: float, step=0.01, n=180):
        self.top, self.z, self.step, self.n = top, z, step, n
        self.ang = np.linspace(-np.pi, np.pi, n, endpoint=False)
        D = np.stack([np.sin(self.ang), np.cos(self.ang)], axis=1)
        rows = []
        for k in range(int((top - 0.04) / step)):
            y = top - k * step
            q = P[np.abs(P[:, 1] - y) < 0.012][:, [0, 2]] - [0, z]
            h = q[ConvexHull(q).vertices]
            m = np.roll(h, -1, axis=0) - h
            nrm = np.stack([m[:, 1], -m[:, 0]], axis=1)
            nrm /= np.linalg.norm(nrm, axis=1, keepdims=True)
            off = np.einsum("ij,ij->i", nrm, h)
            with np.errstate(divide="ignore"):
                t = off / (D @ nrm.T)
            rows.append(np.where(t > 0, t, np.inf).min(axis=1))
        self.R = np.asarray(rows)
        self.fall = np.maximum.accumulate(self.R, axis=0)

    def __call__(self, ang, y, falling=True):
        R = self.fall if falling else self.R
        k = np.clip((self.top - np.asarray(y)) / self.step, 0, len(R) - 1.001)
        a = (np.asarray(ang) + np.pi) / (2 * np.pi) * self.n
        k0, a0 = k.astype(int), np.floor(a).astype(int)
        fk, fa = k - k0, a - a0
        g = lambda i, j: R[i, j % self.n]
        return (g(k0, a0) * (1 - fa) + g(k0, a0 + 1) * fa) * (1 - fk) + (g(k0 + 1, a0) * (1 - fa) + g(k0 + 1, a0 + 1) * fa) * fk


# --------------------------------------------------------------------------
# hanging
# --------------------------------------------------------------------------
class Room:
    """The posed body, and the way in and out of its stance."""

    def __init__(self, suit):
        ctx = suit.ctx
        self.suit, self.ctx, self.rig = suit, ctx, ctx.rig
        self.stance = Stance(ctx.rig, ctx.J0)
        rig = ctx.rig
        self.P = Stance.pose(self.stance.matrices(rig.joints, rig.weights), ctx.P0)
        body = ctx.group_tris("body")
        skip = [i for i, n in enumerate(rig.names) if n.startswith(("lowerarm", "hand", "thumb", "index", "middle", "ring", "pinky", "head"))]
        self.body_tris = body[~np.isin(rig.dominant[body], skip).any(axis=1)]
        self.body = Collider(self.P, self.body_tris)
        self.surfaces = {}
        arms = [i for i, n in enumerate(rig.names) if n.startswith(("upperarm", "clavicle"))]
        low = self.body.pts[~np.isin(rig.dominant[self.body.src], arms)]
        z = float(suit.torso_z)
        self.waist = Waist(low, 1.08, z)
        self.z = z

    def surface(self, name: str, side: int = 0) -> geom.TriMesh:
        key = (name, side)
        if key not in self.surfaces:
            tris = self.ctx.surface(name).tris
            if name == "hang":
                arms = [i for i, n in enumerate(self.rig.names) if n.startswith(("upperarm", "lowerarm", "hand", "clavicle"))]
                tris = tris[~np.isin(self.rig.dominant[tris], arms).any(axis=1)]
            if side:
                tris = tris[self.ctx.P0[tris][:, :, 0].mean(axis=1) * side > 0]
            self.surfaces[key] = geom.TriMesh(self.P, tris)
        return self.surfaces[key]

    def hold(self, X: np.ndarray, surface: str, sides: np.ndarray | None):
        """What each point is bound to: ids and weights on the body, from the posed position."""
        ids, bary = np.zeros((len(X), 3), dtype=np.int64), np.zeros((len(X), 3))
        for s in ((1, -1) if sides is not None else (0,)):
            m = sides == s if sides is not None else np.ones(len(X), dtype=bool)
            mesh = self.surface(surface, s)
            t, b, _ = mesh.closest(X[m])
            ids[m], bary[m] = mesh.tris[t], b
        return ids, np.clip(bary, 0, 1)

    def out(self, X: np.ndarray, grip, skirt: bool) -> tuple[np.ndarray, np.ndarray]:
        """Back to the A-pose: positions, and the points they are anchored to."""
        ids, bary = grip
        joints, weights = blend_weights(self.rig, ids, bary)
        V = X.copy()
        for _ in range(4 if skirt else 1):
            j, w = share_legs(self.rig, joints, weights, V[:, 0]) if skirt else (joints, weights)
            V = Stance.unpose(self.stance.matrices(j, w), X)
        return V, np.einsum("nk,nkj->nj", bary, self.ctx.P0[ids])

    def pose(self, V: np.ndarray, grip) -> np.ndarray:
        return Stance.pose(self.stance.matrices(*blend_weights(self.rig, *grip)), V)


def tethers(rest: np.ndarray, held: np.ndarray, sides=None) -> tuple[np.ndarray, np.ndarray]:
    """The nearest pinned point on the same side, and how far away the cut puts it."""
    root = np.arange(len(rest))
    far = np.zeros(len(rest))
    for s in ((1, -1) if sides is not None else (0,)):
        m = sides == s if sides is not None else np.ones(len(rest), dtype=bool)
        pins = np.nonzero(held & m)[0]
        d, i = cKDTree(rest[pins]).query(rest[m])
        root[m], far[m] = pins[i], d
    return root, far * 1.004


def relaxed(V: np.ndarray, T: np.ndarray, n: int) -> np.ndarray:
    c = Cloth(V.copy(), T)
    smooth(c, iterations=n, lam=0.5)
    return c.V


def diffused(D: np.ndarray, T: np.ndarray, n: int) -> np.ndarray:
    """A per-vertex quantity averaged with its neighbours, `n` times over."""
    E = np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), axis=1), axis=0)
    k = len(D)
    A = coo_matrix((np.ones(len(E) * 2), (E.T.ravel(), E[:, ::-1].T.ravel())), shape=(k, k)).tocsr()
    deg = np.asarray(A.sum(axis=1)).ravel() + 1
    for _ in range(n):
        D = ((A @ D).T + D.T).T / (deg[:, None] if D.ndim > 1 else deg)
    return D


def shade(room: Room, X: np.ndarray, T: np.ndarray, depth: float = 0.55) -> np.ndarray:
    """Soft shadow in the folds and between the legs."""
    N = geom.vertex_normals(X, T)
    v = visibility(X, N, [(X, T), (room.P, room.body_tris)], rays=48)
    v = v / max(np.percentile(v, 85), 1e-6)
    s = np.clip(1 - depth * (1 - np.clip(v, 0, 1)), 0.3, 1.0)
    return diffused(s, T, 2)


def turned(c: Cloth, s: Skin, thick: float = 0.0022, depth: float = 0.014) -> tuple[Cloth, Skin]:
    """Turn every open edge under, so cloth has a thickness where it ends."""
    V, T = [c.V], [c.T]
    N = c.normals()
    attrs = {k: [v] for k, v in c.attrs.items()}
    uv_of = np.zeros((len(c.V), 2))
    uv_of[s.of] = s.uv
    of, tris, uvs = [s.of], [s.tris], [s.uv]
    n, m = len(c.V), len(s.of)
    tree = cKDTree(c.V)
    for loop in loops(c.T):
        if len(loop) < 12:
            continue
        P = c.V[loop]
        along = np.roll(P, -1, axis=0) - np.roll(P, 1, axis=0)
        inward = geom.unit(np.cross(N[loop], along))
        rings = [P - N[loop] * thick * 0.35 - inward * thick * 0.5, P - N[loop] * thick, P + inward * depth - N[loop] * thick]
        k = len(loop)
        src = [loop, loop, tree.query(P + inward * depth)[1]]
        prev, prev_r = loop, None
        for r, (R, sr) in enumerate(zip(rings, src)):
            ids = n + np.arange(k)
            V.append(R)
            for key in attrs:
                attrs[key].append(c.attrs[key][sr])
            a, b = prev, np.roll(prev, -1)
            d, e = ids, np.roll(ids, -1)
            quad = np.concatenate([np.stack([a, d, b], 1), np.stack([b, d, e], 1)])
            T.append(quad)
            if prev_r is None:
                of.append(loop)
                uvs.append(uv_of[loop])
                prev_r = m + np.arange(k)
                m += k
            rid = m + np.arange(k)
            of.append(ids)
            uvs.append(np.minimum(uv_of[sr] + (0.0004 * (r + 1)), np.maximum(uv_of[sr], 1.0)))
            a, b = prev_r, np.roll(prev_r, -1)
            d, e = rid, np.roll(rid, -1)
            tris.append(np.concatenate([np.stack([a, d, b], 1), np.stack([b, d, e], 1)]))
            prev, prev_r = ids, rid
            n += k
            m += k
    return (Cloth(np.concatenate(V), np.concatenate(T), {k: np.concatenate(v) for k, v in attrs.items()}),
            Skin(np.concatenate(of), np.concatenate(tris), np.concatenate(uvs)))


def finish(room: Room, X, T, skin: Skin, surface: str, sides, meta: dict, depth=0.55, keep=None):
    """`keep`: what the first vertices were already bound to, and how many there are."""
    skirt = surface == "hang"
    grip = room.hold(relaxed(X, T, 40) if skirt else relaxed(X, T, 6), surface, sides)
    if keep:
        for mine, theirs in zip(grip, keep):
            mine[:len(theirs)] = theirs
    V, A = room.out(X, grip, skirt)
    c = Cloth(V, T, {"tint": shade(room, X, T, depth), "ax": A[:, 0], "ay": A[:, 1], "az": A[:, 2]})
    c, skin = turned(c, skin)
    return c, {**meta, "skin": skin, "layer": meta.get("layer", 1), **({"skirt": True, "hangs": True} if skirt else {})}


# --------------------------------------------------------------------------
# legs
# --------------------------------------------------------------------------
def leg_axis(suit, V, side):
    """For each point: centre of its leg at that height, and its own radius from it."""
    c = np.zeros((len(V), 2))
    for s, sign in (("l", 1), ("r", -1)):
        m = side == sign
        ys = [suit.ankle[s][1], suit.knee[s][1], suit.hip[s][1]]
        for i, k in enumerate((0, 2)):
            c[m, i] = np.interp(V[m, 1], ys, [suit.ankle[s][k], suit.knee[s][k], suit.hip[s][k]])
    return c


def side_of(c: Cloth) -> np.ndarray:
    return np.where(c.V[:, 0] >= 0, 1, -1)


def widen(suit, c: Cloth, side, amount) -> None:
    """Scale the leg about its own axis; `amount` per vertex, 0 leaves it."""
    at = leg_axis(suit, c.V, side)
    d = c.V[:, [0, 2]] - at
    c.V[:, [0, 2]] = at + d * (1 + np.asarray(amount))[:, None]
    wrong = c.V[:, 0] * side < 0.002
    c.V[wrong, 0] = 0.002 * side[wrong]


def hang_legs(room: Room, c: Cloth, skin: Skin, meta: dict, *, gap, wide, extra, pin, steps, bend=0.12, round_=0.0):
    suit = room.suit
    side = np.where(c.V[:, 0] >= 0, 1, -1)
    middle = np.abs(c.V[:, 0]) < 0.004
    push_out(c, suit.body, gap)
    grip = room.hold(room_pose_guess(room, c.V, side), "tights", side)
    X = room.pose(c.V, grip)
    r = c.copy()
    r.V = X.copy()
    widen(suit, r, side, wide(X))
    top = X[:, 1].max()
    y = X[:, 1]
    mass = smoothstep(pin, pin + 0.03, top - y)
    rest = r.V.copy()
    # Longer than the leg it is worn on: the spare gathers where it can.
    below = np.clip(suit.y_knee + 0.10 - y, 0, None)
    rest[:, 1] -= below * extra
    g = gap + 0.010 * smoothstep(0.21, 0.13, y) * (y.min() < 0.2)      # over a shoe, not just a foot
    rng = np.random.default_rng(7)
    start = r.V + rng.normal(0, 0.0007, X.shape) * mass[:, None]
    X = simulate(start, c.T, rest, room.body, gap=g, steps=steps, gravity=6.0, bend=bend, friction=0.4,
                 inv_mass=np.where(mass < 0.02, 0.0, mass), sides=np.where(middle, 0, side),
                 tether=tethers(rest, mass < 0.02, side))
    X = relaxed(X, c.T, 2)
    # a hem is two or three layers sewn together, too stiff to curl
    near = smoothstep(0.075, 0.02, y - y.min())[:, None]
    X = X + (r.V + diffused(X - r.V, c.T, 60) - X) * near
    return finish(room, X, c.T, skin, "tights", side, meta)


def room_pose_guess(room, V, side):
    """A-pose points roughly carried to the stance, enough to find what is under them."""
    surf = room.ctx.surface("tights")
    t, b, _ = surf.closest(V)
    return room.pose(V, (surf.tris[t], np.clip(b, 0, 1)))


def lift_waist(suit, c: Cloth, by: float) -> None:
    """The source sits on the hip bones: carry its waistband up to a mid rise,
    drawn in to the body it then lies on."""
    top = float(c.V[:, 1].max())
    k = smoothstep(top - 0.13, top - 0.02, c.V[:, 1])
    c.V[:, 1] += by * k
    _, _, q = suit.body.closest(c.V, k=10)
    off = c.V - q
    far = np.linalg.norm(off, axis=1)
    c.V -= off * (np.clip(far - 0.007, 0, None) / np.maximum(far, 1e-9) * k)[:, None]
    smooth(c, iterations=3, lam=0.4)


def straight(suit, X, side, knee: float, hem: float) -> np.ndarray:
    """How much to widen each point so that the leg goes from `knee` to `hem`
    (radii) in one line, whatever the calf under it or the source's flare do."""
    at = leg_axis(suit, X, side)
    r = np.linalg.norm(X[:, [0, 2]] - at, axis=1)
    want = np.interp(X[:, 1], [suit.y_ankle, suit.y_knee], [hem, knee])
    mean = np.ones(len(X)) * 0.08
    y = np.round(X[:, 1] / 0.02).astype(int)
    for s in (1, -1):
        for level in np.unique(y[side == s]):
            m = (side == s) & (y == level)
            mean[m] = r[m].mean()
    return (want / np.maximum(mean, 1e-3) - 1) * smoothstep(suit.y_knee + 0.10, suit.y_knee - 0.06, X[:, 1])


def make_jeans(room):
    c, s = panel(room.ctx, "male_casualsuit03", 2, lambda V: V[:, 1].min() < 0.2)
    s.uv = to_sheet(s.uv, JEANS_SHEET)
    k = room.suit
    lift_waist(k, c, 0.035)
    return hang_legs(room, c, s, {"slot": "bottom", "label": "Jeans", "detail": {"map": "cloth_jeans"}}, gap=0.005, pin=0.05, steps=500,
                     wide=lambda X: 0.03 * smoothstep(k.y_crotch, k.y_knee, X[:, 1]) + straight(k, X, side_of(c), 0.070, 0.064), extra=0.006)


def plain_legs(room):
    """The same pattern as the jeans, for cloth that is not denim."""
    c, s = panel(room.ctx, "male_casualsuit03", 2, lambda V: V[:, 1].min() < 0.2)
    s.uv = to_sheet(s.uv, JEANS_SHEET)
    return c, s


def make_trousers(room):
    c, s = plain_legs(room)
    k = room.suit
    lift_waist(k, c, 0.045)
    return hang_legs(room, c, s, {"slot": "bottom", "label": "Wide trousers", "detail": {"map": "cloth_trousers"}}, gap=0.007, pin=0.045, steps=500,
                     wide=lambda X: 0.10 * smoothstep(k.y_crotch + 0.06, k.y_knee, X[:, 1]) + straight(k, X, side_of(c), 0.086, 0.082), extra=0.004, bend=0.25)


def make_shorts(room):
    c, s = plain_legs(room)
    k = room.suit
    c, s = cut_short(c, s, c.V[:, 1] - (k.y_knee + 0.13))
    return hang_legs(room, c, s, {"slot": "bottom", "label": "Shorts", "detail": {"map": "cloth_trousers"}}, gap=0.007, pin=0.045, steps=450,
                     wide=lambda X: 0.2 * smoothstep(k.y_crotch + 0.07, k.y_knee + 0.13, X[:, 1]), extra=0.0, bend=0.3)


def tight_legs(room):
    c, s = panel(room.ctx, "female_sportsuit01", 1, lambda V: V[:, 1].min() < 0.2)
    s.uv = to_sheet(s.uv, LEGGINGS_SHEET)
    return c, s


def make_leggings(room):
    suit = room.suit
    c, s = tight_legs(room)
    side = np.where(c.V[:, 0] >= 0, 1, -1)
    # Skin-tight on the leg; across the seat and between the legs it bridges.
    for _ in range(3):
        _, _, q = suit.body.closest(c.V)
        off = c.V - q
        far = np.linalg.norm(off, axis=1)
        leg = smoothstep(0.12, 0.35, suit.t_leg(c.V))
        c.V -= off * (np.clip(far - 0.003, 0, None) / np.maximum(far, 1e-9) * leg)[:, None]
        smooth(c, iterations=2, lam=0.4)
        push_out(c, suit.body, 0.003)
    grip = room.hold(room_pose_guess(room, c.V, side), "tights", side)
    X = room.pose(c.V, grip)
    return finish(room, X, c.T, s, "tights", side, {"slot": "bottom", "label": "Leggings", "detail": {"map": "cloth_leggings"}}, depth=0.35)


# --------------------------------------------------------------------------
# UV sheets: which part of each source image, or which heights, fill ours
# --------------------------------------------------------------------------
JEANS_SHEET = (0.055, 0.005, 0.825, 0.592)
LEGGINGS_SHEET = (0.01, 0.43, 0.76, 0.99)


def to_sheet(uv, box):
    return (uv - [box[0], box[1]]) / [box[2] - box[0], box[3] - box[1]]


# Skirts and dresses: u runs round from the centre back, v down, in three
# pieces: metres from the waist, whatever is between, metres from the hem.
SKIRT_V = ((0.20, 0.30), (0.10, 0.80))
DRESS_WAIST_V = 0.38          # a dress's bodice fills the sheet down to here


def ladder(down, up, v):
    """v for something `down` metres below the top and `up` above the hem."""
    (a, va), (b, vb) = v
    mid = va + (vb - va) * np.clip((down - a) / np.maximum(down - a + up - b, 1e-6), 0, 1)
    return np.where(down < a, va * down / a, np.where(up < b, 1 - (1 - vb) * up / b, mid))


# --------------------------------------------------------------------------
# skirts
# --------------------------------------------------------------------------
def flare(room, ang, y, waist, ease, open_, hip=0.93):
    """Radius of the cut: fitted to the hip, then opening by `open_` per metre."""
    r = room.waist(ang, y, falling=True) + ease
    return r + np.clip(hip - y, 0, None) * open_


def make_skirt(room, label, hem, open_, cols, bend=0.08):
    suit = room.suit
    waist = suit.y_waist - 0.03
    rows = int(round((waist - hem) / 0.0160))
    ang = np.linspace(-np.pi, np.pi, cols, endpoint=False)
    y = np.linspace(waist, hem, rows + 1)
    G, Y = np.meshgrid(ang, y)
    # the cut is even all round once it leaves the hip
    r = flare(room, G, Y, waist, 0.006, open_)
    X = np.stack([np.sin(G) * r, Y, np.cos(G) * r + room.z], axis=2).reshape(-1, 3)
    i = np.arange((rows + 1) * cols).reshape(rows + 1, cols)
    a, b = i[:-1], np.roll(i, -1, axis=1)[:-1]
    d, e = i[1:], np.roll(i, -1, axis=1)[1:]
    T = np.concatenate([np.stack([a, d, b], 2).reshape(-1, 3), np.stack([b, d, e], 2).reshape(-1, 3)])
    u = np.arange(cols + 1) / cols
    v = ladder(waist - y, y - hem, SKIRT_V)
    j = np.arange((rows + 1) * (cols + 1)).reshape(rows + 1, cols + 1)
    ja, jb, jd, je = j[:-1, :-1], j[:-1, 1:], j[1:, :-1], j[1:, 1:]
    skin = Skin(np.concatenate([i, i[:, :1]], axis=1).ravel(),
                np.concatenate([np.stack([ja, jd, jb], 2).reshape(-1, 3), np.stack([jb, jd, je], 2).reshape(-1, 3)]),
                np.stack(np.broadcast_arrays(u[None, :], v[:, None]), axis=2).reshape(-1, 2))
    mass = smoothstep(0.09, 0.18, waist - X[:, 1])      # smooth where a top hangs over it
    rng = np.random.default_rng(3)
    start = X + folds_seed(rng, G.ravel(), waist - X[:, 1], 0.004)
    X = simulate(start, T, X, room.body, gap=0.006, steps=500, gravity=7.0, bend=bend, friction=0.3,
                 inv_mass=np.where(mass < 0.02, 0, mass), tether=tethers(X, mass < 0.02))
    X = relaxed(X, T, 2)
    return finish(room, X, T, skin, "hang", None, {"slot": "bottom", "label": label, "detail": {"map": "cloth_skirt"}})


def folds_seed(rng, ang, down, size):
    """The unevenness real cloth always has, which is where its folds begin."""
    w = sum(rng.normal() * np.sin(k * ang + rng.uniform(0, 6.3)) for k in range(5, 17)) / 3
    w = w * size * smoothstep(0.08, 0.4, down)
    return np.stack([np.sin(ang) * w, 0 * w, np.cos(ang) * w], axis=1)


# --------------------------------------------------------------------------
# dresses
# --------------------------------------------------------------------------
def make_dress(room, label, hem, sleeve, neck, open_, bend=0.08):
    from . import garments as g   # it hands these templates to this module

    suit = room.suit
    waist = suit.y_waist - 0.015
    ease = 0.007
    b = g.finish(suit, g.cut_top(suit, waist, sleeve, neck), ease, arm_ease=1.6, relax=9)
    g.drape_torso(suit, b, 0.18, taper=0.12)
    smooth(b, iterations=5, lam=0.45)
    push_out(b, suit.body, ease)
    b = b.compact()
    g._true(suit, b, {"hem": waist, "sleeve": sleeve, "neck": neck})
    g.settle(suit, b, 0.007)
    push_out(b, suit.body, 0.007)

    surf = suit.ctx.surface("hang")
    if sleeve is None:
        # An armhole belongs to the body; bound to the arm, it goes down with it.
        arms = [i for i, n in enumerate(room.rig.names) if n.startswith(("upperarm", "lowerarm"))]
        surf = geom.TriMesh(surf.P, surf.tris[~np.isin(room.rig.dominant[surf.tris], arms).any(axis=1)])
    t, bary, _ = surf.closest(b.V)
    bodice = (surf.tris[t], np.clip(bary, 0, 1))
    X = room.pose(b.V, bodice)
    arm = b.attrs["arm"]
    loop = min(loops(b.T), key=lambda l: X[l, 1].mean())
    ang = np.arctan2(X[loop, 0], X[loop, 2] - room.z)
    r0 = np.hypot(X[loop, 0], X[loop, 2] - room.z)
    y0 = X[loop, 1]
    rows = int(round((waist - hem) / 0.0176))
    V, T, n, prev = [X], [b.T], len(X), loop
    for k in range(1, rows + 1):
        y = y0 + (hem - y0) * k / rows
        r = np.maximum(r0, flare(room, ang, y, waist, ease, open_, hip=0.965))
        V.append(np.stack([np.sin(ang) * r, y, np.cos(ang) * r + room.z], axis=1))
        ids = n + np.arange(len(loop))
        a, c, d, e = prev, np.roll(prev, -1), ids, np.roll(ids, -1)
        T.append(np.concatenate([np.stack([a, d, c], 1), np.stack([c, d, e], 1)]))
        prev, n = ids, n + len(loop)
    X, T = np.concatenate(V), np.concatenate(T)
    arm = np.concatenate([arm, np.zeros(len(X) - len(arm))])

    # UVs: round the body from the centre back; sleeves on a plain patch of the sheet
    A = np.arctan2(X[:, 0], X[:, 2] - room.z)
    u = (A[T] + np.pi) / (2 * np.pi)
    u = np.where((u.max(axis=1) - u.min(axis=1) > 0.5)[:, None] & (u < 0.5), u + 1, u)
    top = X[:, 1].max()
    v = np.where(X[:, 1] > waist, (top - X[:, 1]) / (top - waist) * DRESS_WAIST_V,
                 DRESS_WAIST_V + (1 - DRESS_WAIST_V) * ladder(waist - X[:, 1], X[:, 1] - hem, ((0.12, 0.2), (0.10, 0.8))))
    uv = np.stack([u, v[T]], axis=2)
    on_arm = arm[T].mean(axis=1) > 0.45
    uv[on_arm] = np.stack([0.31 + 0.12 * ((X[T][on_arm][:, :, 2] + 0.15) / 0.3), 0.66 + 0.14 * (1.45 - X[T][on_arm][:, :, 1]) / 0.35], axis=2)
    skin = Skin.corners(T, uv)

    down = waist - X[:, 1]
    # the bodice is cut to the body and stays; what hangs from it is free
    mass = smoothstep(-0.03, 0.06, down)
    mass = np.maximum(mass, 0.0)
    rng = np.random.default_rng(5)
    start = X + folds_seed(rng, A, down, 0.004)
    X = simulate(start, T, X, room.body, gap=0.005, steps=500, gravity=7.0, bend=bend, friction=0.3,
                 inv_mass=np.where(mass < 0.02, 0, mass), tether=tethers(X, mass < 0.02))
    X = np.where((mass < 0.02)[:, None], start, relaxed(X, T, 2))
    return finish(room, X, T, skin, "hang", None, {"slot": "dress", "label": label, "layer": 2, "bare_arms": sleeve is None, "detail": {"map": "cloth_dress"}}, keep=bodice)


# --------------------------------------------------------------------------
def tailored(suit, only=NAMES) -> dict[str, tuple[Cloth, dict]]:
    """Every template this module makes, as `garments.py` keeps them."""
    room = Room(suit)
    k = suit
    make = {
        "leggings": lambda: make_leggings(room),
        "jeans": lambda: make_jeans(room),
        "trousers": lambda: make_trousers(room),
        "shorts": lambda: make_shorts(room),
        "skirt_mini": lambda: make_skirt(room, "Mini skirt", k.y_crotch - 0.10, 0.12, 116),
        "skirt_midi": lambda: make_skirt(room, "Midi skirt", k.y_knee - 0.10, 0.24, 132),
        "skirt_maxi": lambda: make_skirt(room, "Maxi skirt", k.y_ankle + 0.06, 0.14, 132),
        "dress_mini": lambda: make_dress(room, "Mini dress", k.y_crotch - 0.12, None, "scoop", 0.28),
        "dress_midi": lambda: make_dress(room, "Midi dress", k.y_knee - 0.10, 0.5, "scoop", 0.28),
        "dress_maxi": lambda: make_dress(room, "Maxi dress", k.y_ankle + 0.06, None, "scoop", 0.18),
    }
    if suit.ctx.textures:
        from .bottom_details import paint

        c, s = plain_legs(room)
        tight, ts = tight_legs(room)
        for name, size in paint(suit.ctx, suit, {"jeans": (c.V, s), "leggings": (tight.V, ts)}, suit.ctx.textures).items():
            print(f"  cloth_{name:<18} {size / 1e3:>7.0f} kB")
    return {name: make[name]() for name in only}
