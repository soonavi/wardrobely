"""Tops and outerwear, made from MakeHuman's modelled CC0 clothes.

Each template starts as a real garment - its pattern pieces, collar, sleeves and
UVs - fitted to our body the way MakeHuman fits it. It is then eased, cut or
extended into the template it has to be, given an edge with some thickness, and
its seams, ribbing, stitching and creases are baked into one detail image.

The creases are taken from the source garments' normal maps. Their colour maps
are not used at all: they carry prints and marks, and the wearer picks the
colour. Everything else in the image is drawn here, in metres.
"""
from __future__ import annotations

import os

import numpy as np
from scipy import ndimage as ndi
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from . import detail, geom
from .cloth import Cloth, clip, hang, merge, push_out, smooth, subdivide
from .proxies import Proxy, cc0_folder, rounder

RAW = ("sx", "sy", "sz")      # where the vertex was on the source garment
ON = ("ax", "ay", "az")       # the point of the body it hangs from
PLAIN = 0.004                 # corner of every image that has no detail at all


def ramp(x, a, b):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


# --------------------------------------------------------------------------
# the source garments
# --------------------------------------------------------------------------
class Source:
    """One garment of the CC0 pack, still in its own shape and UVs."""

    def __init__(self, suit, name: str, keep, fine: bool = False, collar: float | None = None):
        self.folder, self.name = cc0_folder(suit.ctx.system, "clothes", name), name
        p = Proxy(suit.ctx, self.folder)
        c = p.quad_uvs
        corners = np.concatenate([p.quads.reshape(-1, 1), np.round(c.reshape(-1, 2) * 1e6)], axis=1).astype(np.int64)
        _, vt = np.unique(corners, axis=0, return_inverse=True)
        vt = vt.reshape(-1, 4)
        e = np.concatenate([vt[:, [k, (k + 1) % 4]] for k in range(4)])
        n = vt.max() + 1
        _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
        isl = lab[vt[:, 0]]
        mine = np.zeros(len(isl), dtype=bool)
        for i in np.unique(isl):
            f = isl == i
            mine[f] = keep(c[f].reshape(-1, 2).mean(axis=0), int(f.sum()), p.V[p.quads[f]].reshape(-1, 3).mean(axis=0))
        mine &= ~self.lining(suit, p, collar)
        p.quads, p.quad_uvs = p.quads[mine], p.quad_uvs[mine]
        if fine:
            q = Proxy.__new__(Proxy)
            q.V, q.quads, q.quad_uvs = p.on.copy(), p.quads.copy(), p.quad_uvs.copy()
            rounder(p)
            rounder(q)
            p.on = q.V
        p.split()
        on = p.on[p.weld]
        P = p.P
        attrs = {"u": p.uv[:, 0], "v": p.uv[:, 1]}
        for k in range(3):
            attrs[RAW[k]], attrs[ON[k]] = P[:, k].copy(), on[:, k].copy()
        near = cKDTree(suit.tights.V).query(on)[1]
        attrs["arm"] = suit.tights.attrs["arm"][near]
        self.cloth = Cloth(P.copy(), p.tris, attrs)

    @staticmethod
    def lining(suit, p: Proxy, collar: float | None) -> np.ndarray:
        """Cloth turned to the inside of hems, cuffs and plackets. We turn our
        own edges, and easing the garment would push this layer through it.
        A collar's underside is wanted: everything on the body above
        `collar`, measured from the chest, stays."""
        mid = p.V[p.quads].mean(axis=1)
        n = np.cross(p.V[p.quads[:, 2]] - p.V[p.quads[:, 0]], p.V[p.quads[:, 3]] - p.V[p.quads[:, 1]])
        t, _, _ = suit.body.closest(mid, k=10)
        out = geom.face_normals(suit.body.P, suit.body.tris[t])
        inward = np.einsum("ij,ij->i", geom.unit(n), geom.unit(out)) < 0.05
        if collar is not None:
            inward &= (mid[:, 1] < suit.y_chest + collar) | (np.abs(mid[:, 0]) > 0.2)
        return inward

    def normals(self) -> np.ndarray:
        img = detail.read(os.path.join(self.folder, self.name + "_normal.png"), 2048)[..., :2] * 2 - 1
        img[np.abs(img).max(axis=2) > 0.98] = 0          # unpainted
        return img


# --------------------------------------------------------------------------
# working on a mesh whose pattern pieces are separate
# --------------------------------------------------------------------------
def weld_ids(c: Cloth) -> tuple[np.ndarray, np.ndarray]:
    _, first, ids = np.unique(np.round(c.V * 1e5).astype(np.int64), axis=0, return_index=True, return_inverse=True)
    return first, ids.ravel()


class Welded:
    """`with Welded(c) as w`: reshape w as one closed surface, and c follows."""

    def __init__(self, c: Cloth):
        self.c = c
        self.first, self.ids = weld_ids(c)

    def surface(self) -> Cloth:
        T = self.ids[self.c.T]
        T = T[(T[:, 0] != T[:, 1]) & (T[:, 1] != T[:, 2]) & (T[:, 0] != T[:, 2])]
        return Cloth(self.c.V[self.first].copy(), T, {k: v[self.first].copy() for k, v in self.c.attrs.items()})

    def __enter__(self) -> Cloth:
        self.w = self.surface()
        return self.w

    def __exit__(self, *failed) -> None:
        self.c.V = self.w.V[self.ids]


def loops(c: Cloth) -> list[np.ndarray]:
    """Every edge of the garment, as a dense string of points."""
    w = Welded(c).surface()
    e = np.sort(np.concatenate([w.T[:, [0, 1]], w.T[:, [1, 2]], w.T[:, [2, 0]]]), axis=1)
    e, count = np.unique(e, axis=0, return_counts=True)
    e = e[count == 1]
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(w.V),) * 2), directed=False)
    out = []
    for i in np.unique(lab[e[:, 0]]):
        s = e[lab[e[:, 0]] == i]
        t = np.linspace(0, 1, 8, endpoint=False)[None, :, None]
        out.append((w.V[s[:, 0]][:, None] * (1 - t) + w.V[s[:, 1]][:, None] * t).reshape(-1, 3))
    return out


class Edges:
    """Names a garment's openings and measures how far a point is from each."""

    def __init__(self, suit, c: Cloth):
        self.kinds: dict[str, list[np.ndarray]] = {"hem": [], "cuff": [], "neck": []}
        for pts in loops(c):
            if np.ptp(pts, axis=0).max() < 0.05:
                continue
            m = pts.mean(axis=0)
            wide = np.abs(pts[:, 0]).min() > 0.09
            kind = "cuff" if wide else "neck" if m[1] > suit.y_chest else "hem"
            self.kinds[kind].append(pts)

    def far(self, kind: str, P: np.ndarray) -> np.ndarray:
        pts = self.kinds[kind]
        return cKDTree(np.concatenate(pts)).query(P)[0] if pts else np.full(len(P), 9.0)


def close_holes(c: Cloth, most: float = 0.05) -> Cloth:
    """Buttonholes and the like, filled where they are."""
    e = np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]], c.T[:, [2, 0]]])
    _, inv, count = np.unique(np.sort(e, axis=1), axis=0, return_inverse=True, return_counts=True)
    e = e[count[inv.ravel()] == 1]
    n = len(c.V)
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    V, T, attrs = [c.V], [c.T], {k: [v] for k, v in c.attrs.items()}
    for i in np.unique(lab[e[:, 0]]):
        ring = e[lab[e[:, 0]] == i]
        ids = np.unique(ring)
        if np.ptp(c.V[ids], axis=0).max() > most or len(ids) < 3 or (c.attrs["arm"][ids].mean() > 0.6 and np.ptp(c.V[ids], axis=0).max() > 0.035):
            continue
        at = sum(len(x) for x in V)
        V.append(c.V[ids].mean(axis=0)[None])
        for k, v in c.attrs.items():
            attrs[k].append([v[ids].mean()])
        T.append(np.stack([ring[:, 1], ring[:, 0], np.full(len(ring), at)], axis=1))
    return Cloth(np.concatenate(V), np.concatenate(T), {k: np.concatenate(v) for k, v in attrs.items()})


def trim(suit, c: Cloth, by: float = 0.012) -> Cloth:
    """Cut every opening again, `by` inside where it was: one even line."""
    e = Edges(suit, c)
    return clip(c, np.minimum.reduce([e.far(k, c.V) for k in ("hem", "cuff", "neck")]) - by)


def even(suit, c: Cloth, order: int = 4, kinds=("neck", "hem"), reach: float = 0.035) -> None:
    """Draw each round opening as the one smooth curve it was cut to be; the
    cloth behind follows, less and less."""
    with Welded(c) as w:
        e = np.sort(np.concatenate([w.T[:, [0, 1]], w.T[:, [1, 2]], w.T[:, [2, 0]]]), axis=1)
        e, count = np.unique(e, axis=0, return_counts=True)
        b = np.unique(e[count == 1])
        edges = Edges(suit, w)
        for kind in kinds:
            for line in edges.kinds[kind]:
                mine = b[cKDTree(line).query(w.V[b])[0] < 1e-6]
                p = w.V[mine]
                m = line.mean(axis=0)

                def basis(q):
                    a = np.arctan2(q[:, 0] - m[0], q[:, 2] - m[2])
                    return np.stack([np.ones(len(a))] + [g(k * a) for k in range(1, order + 1) for g in (np.cos, np.sin)], axis=1)
                fit = basis(p) @ np.linalg.lstsq(basis(line), line, rcond=None)[0]
                d, i = cKDTree(p).query(w.V, k=min(8, len(p)))
                pull = 1 / (d + 1e-3) ** 2
                move = ((fit - p)[i] * (pull / pull.sum(axis=1, keepdims=True))[..., None]).sum(axis=1)
                step = move * (1 - ramp(d[:, 0], 0.0, reach))[:, None]
                step[mine] = fit - p
                w.V = w.V + step


def without_scraps(c: Cloth, least: float = 0.12) -> Cloth:
    """Without the slivers that a cut left hanging in the air."""
    ids = Welded(c).ids
    e = ids[np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]]])]
    n = ids.max() + 1
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    of = lab[ids]
    small = np.array([np.ptp(c.V[of == i], axis=0).max() < least for i in range(of.max() + 1)])
    return Cloth(c.V, c.T[~small[of[c.T[:, 0]]]], c.attrs).compact()


def biggest(c: Cloth) -> Cloth:
    """Without any slivers a cut left behind."""
    ids = Welded(c).ids
    e = ids[np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]]])]
    n = ids.max() + 1
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    of = lab[ids[c.T[:, 0]]]
    return Cloth(c.V, c.T[of == np.bincount(of).argmax()], c.attrs).compact()


def rim(c: Cloth, thick: float, deep: float = 0.007) -> Cloth:
    """Turn every edge under, so cloth has a thickness and an inside."""
    first, ids = weld_ids(c)
    w = Welded(c).surface()
    normal = w.normals()[ids]
    T = c.T
    e = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    key = np.sort(ids[e], axis=1)
    _, inv, count = np.unique(key, axis=0, return_inverse=True, return_counts=True)
    made = c.attrs["plain"] > 0                       # buttons and cords are solid already
    out = (count[inv.ravel()] == 1) & ~made[e[:, 0]]
    e = e[out]
    # Which way is into the garment: square to the edge, on its left. Longer
    # edges count for more, so slivers left by a cut do not fray it.
    along = c.V[e[:, 1]] - c.V[e[:, 0]]
    into = np.cross(normal[e[:, 0]] + normal[e[:, 1]], along)
    acc = np.zeros((ids.max() + 1, 3))
    for k in (0, 1):
        np.add.at(acc, ids[e[:, k]], into)
    for _ in range(4):
        spread = acc.copy()
        for a, b in ((0, 1), (1, 0)):
            np.add.at(spread, ids[e[:, a]], 0.5 * acc[ids[e[:, b]]])
        acc = spread
    used = np.unique(e)
    into = geom.unit(acc)[ids[used]]
    n, k = len(c.V), len(used)
    at = np.zeros(n, dtype=np.int64)
    at[used] = np.arange(k)
    ring1 = c.V[used] - normal[used] * thick
    ring2 = ring1 + into * deep - normal[used] * 0.0012
    a, b = e[:, 0], e[:, 1]
    a1, b1, a2, b2 = n + at[a], n + at[b], n + k + at[a], n + k + at[b]
    quads = [np.stack(t, 1) for t in ((b, a, a1), (b, a1, b1), (b1, a1, a2), (b1, a2, b2))]
    return Cloth(np.concatenate([c.V, ring1, ring2]), np.concatenate([T, *quads]),
                 {name: np.concatenate([v, v[used], v[used]]) for name, v in c.attrs.items()})


def repack(c: Cloth, gap: float = 0.006) -> None:
    """Lay the pieces that are left out again, as large as the sheet allows."""
    n = len(c.V)
    e = np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]]])
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    uv = np.stack([c.attrs["u"], c.attrs["v"]], axis=1)
    P = np.stack([c.attrs[k] for k in RAW], axis=1)
    names = [i for i in np.unique(lab) if np.ptp(uv[lab == i], axis=0).max() > 1e-5]
    boxes = {}
    for i in names:
        t = c.T[lab[c.T[:, 0]] == i]
        a, b = uv[t[:, 1]] - uv[t[:, 0]], uv[t[:, 2]] - uv[t[:, 0]]
        flat = np.abs(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]).sum()
        real = np.linalg.norm(np.cross(P[t[:, 1]] - P[t[:, 0]], P[t[:, 2]] - P[t[:, 0]]), axis=1).sum()
        s = np.sqrt(real / max(flat, 1e-12))       # metres per unit, so all pieces share one scale
        lo = uv[lab == i].min(axis=0)
        boxes[i] = (s, lo, np.ptp(uv[lab == i], axis=0) * s)

    def place(scale):
        x, y, row, at = gap + PLAIN * 2, gap, 0.0, {}
        for i in sorted(names, key=lambda i: -boxes[i][2][1]):
            w, h = boxes[i][2] * scale
            if x + w + gap > 1:
                x, y, row = gap, y + row + gap, 0.0
            if x + w + gap > 1 or y + h + gap > 1:
                return None
            at[i] = (x, y)
            x, row = x + w + gap, max(row, h)
        return at

    lo, hi = 0.05, 5.0
    for _ in range(40):
        m = 0.5 * (lo + hi)
        lo, hi = (m, hi) if place(m) else (lo, m)
    at = place(lo)
    for i in np.unique(lab):
        sel = lab == i
        uv[sel] = (uv[sel] - boxes[i][1]) * boxes[i][0] * lo + at[i] if i in boxes else PLAIN / 2
    c.attrs["u"], c.attrs["v"] = uv[:, 0], uv[:, 1]


# --------------------------------------------------------------------------
# shaping
# --------------------------------------------------------------------------
def ease(suit, c: Cloth, out: float, loose: float = 0.0, relax: int = 0, taper: float = 0.03,
         gather: float = 0.0, body: float | None = None, settle: float = 1.0,
         collar: bool = False, arms: float = 0.0) -> None:
    """Stand the cloth off by `out`, let it hang, and draw it in again over the
    last `gather` metres before the hem and cuffs, as ribbing does."""
    w = Welded(c)
    with w as s:
        if relax:
            smooth(s, iterations=relax, lam=0.5)
        e = Edges(suit, s)
        near = np.minimum(e.far("hem", s.V), e.far("cuff", s.V))
        near = np.minimum(near, 0.02 + e.far("neck", s.V))
        amount = np.ones(len(s.V)) if gather <= 0 else 0.35 + 0.65 * ramp(near, 0.0, gather)
        s.V = s.V + s.normals() * ((out + arms * ramp(s.attrs["arm"], 0.5, 0.8)) * amount)[:, None]
        if loose:
            torso = 1.0 - ramp(s.attrs["arm"], 0.25, 0.6)
            before = s.V.copy()
            hang(s, np.array([0.0, suit.y_chest, suit.torso_z]), np.array([0.0, -1.0, 0.0]), 0.0, loose, taper=taper, weight=torso)
            s.V = before + (s.V - before) * np.minimum(amount * 1.0, 1.0)[:, None]
            smooth(s, iterations=3, lam=0.45)
        push_out(s, suit.body, out if body is None else body)
        # Cloth lies on the top of the shoulder; left standing off it there, it
        # turns into a pad when the arms come down.
        _, _, q = suit.body.closest(s.V, k=10)
        off = s.V - q
        far = np.linalg.norm(off, axis=1)
        joint = np.min([np.linalg.norm(s.V - suit.shoulder[k], axis=1) for k in "lr"], axis=0)
        lie = ramp(s.normals()[:, 1], 0.0, 0.5) * (1 - ramp(joint, 0.13, 0.25)) * settle
        if collar:
            lie *= ramp(np.abs(s.V[:, 0]), 0.10, 0.15)
        want = 0.0055 + 0.3 * out
        before = s.V.copy()
        s.V = s.V - off / np.maximum(far, 1e-9)[:, None] * (np.maximum(far - want, 0) * lie)[:, None]
        moved = Cloth(s.V.copy(), s.T)
        smooth(moved, iterations=4, lam=0.45)
        s.V += (moved.V - s.V) * ramp(np.linalg.norm(s.V - before, axis=1), 0, 0.002)[:, None]


def slim_sleeves(suit, c: Cloth, by: float) -> None:
    """Draw the sleeve in round the forearm, most at the cuff, where models leave a tube."""
    with Welded(c) as w:
        t = suit.t_arm(w.V)
        for s, sign in (("l", 1.0), ("r", -1.0)):
            m = (w.V[:, 0] * sign > 0) & (w.attrs["arm"] > 0.5)
            a, b, e = suit.shoulder[s], suit.elbow[s], suit.wrist[s]
            low = t[m] > 1
            o, d = np.where(low[:, None], b, a), np.where(low[:, None], geom.unit(e - b), geom.unit(b - a))
            at = o + d * np.einsum("ij,ij->i", w.V[m] - o, d)[:, None]
            w.V[m] = at + (w.V[m] - at) * (1 - by * (0.45 * ramp(t[m], 0.15, 0.6) + 0.55 * ramp(t[m], 1.1, 1.9)))[:, None]
        push_out(w, suit.body, 0.006)


def cut_sleeves(suit, c: Cloth) -> Cloth:
    """Armholes: a line round the shoulder, not a stair of triangles."""
    side = np.abs(c.V[:, 0])
    x = abs(float(suit.shoulder["l"][0]))
    y = float(suit.shoulder["l"][1])
    return clip(c, x - 0.040 + 0.055 * ramp(y - c.V[:, 1], 0.03, 0.14) - side)


def button(at: np.ndarray, out: np.ndarray, r: float = 0.0055, n: int = 14) -> Cloth:
    out = geom.unit(out)
    side = geom.unit(np.cross([0.0, 1.0, 0.0], out))
    up = np.cross(out, side)
    a = np.arange(n) * 2 * np.pi / n
    ring = np.cos(a)[:, None] * side + np.sin(a)[:, None] * up
    rows = [(1.0, 0.0), (1.0, 0.0014), (0.86, 0.0022), (0.70, 0.0016), (0.0, 0.0014)]
    V = np.concatenate([at + ring * (r * k) + out * h for k, h in rows])
    T = []
    for i in range(len(rows) - 1):
        for j in range(n):
            p, q = i * n + j, i * n + (j + 1) % n
            T += [(p, q, q + n), (p, q + n, p + n)]
    return Cloth(V, np.asarray(T))


def tube(path: np.ndarray, r: float, n: int = 7) -> Cloth:
    t = geom.unit(np.gradient(path, axis=0))
    side = geom.unit(np.cross(t, [0.31, 0.1, 1.0]))
    up = np.cross(side, t)
    a = np.arange(n) * 2 * np.pi / n
    V = (path[:, None] + r * (np.cos(a)[None, :, None] * side[:, None] + np.sin(a)[None, :, None] * up[:, None])).reshape(-1, 3)
    T = []
    for i in range(len(path) - 1):
        for j in range(n):
            p, q = i * n + j, i * n + (j + 1) % n
            T += [(p, q, q + n), (p, q + n, p + n)]
    return Cloth(V, np.asarray(T))


def fixed(suit, add: Cloth, trim: bool, anchor: np.ndarray | None = None, uv=None) -> Cloth:
    """Dress a made piece in the attributes a garment's pieces carry."""
    n = len(add.V)
    on = add.V if anchor is None else np.repeat(anchor[None], n, axis=0)
    for k in range(3):
        add.attrs[RAW[k]], add.attrs[ON[k]] = add.V[:, k].copy(), on[:, k].copy()
    add.attrs["arm"] = suit.tights.attrs["arm"][cKDTree(suit.tights.V).query(on)[1]]
    add.attrs["u"], add.attrs["v"] = (np.zeros(n), np.zeros(n)) if uv is None else (uv[:, 0], uv[:, 1])
    add.attrs["plain"] = np.ones(n) * (2.0 if trim else 1.0 if uv is None else 0.0)
    return add


def hangs_from(c: Cloth, p: np.ndarray) -> np.ndarray:
    i = cKDTree(c.V).query(p)[1]
    return np.array([c.attrs[k][i] for k in ON])


def front_points(c: Cloth, ys, x: float = 0.0) -> tuple[np.ndarray, np.ndarray]:
    """Points on the outside of the chest at the given heights."""
    w = Welded(c).surface()
    m = geom.TriMesh(w.V, w.T)
    hit, P, t = m.raycast(np.stack([np.full(len(ys), x), ys, np.full(len(ys), 0.6)], axis=1), np.array([0, 0, -1.0]))
    n = geom.face_normals(w.V, w.T[t])
    n = geom.unit(np.where(n[:, 2:] < 0, -n, n))
    hit &= P[:, 2] > np.median(w.V[:, 2])           # not the inside of the back, through a gap
    return P[hit], n[hit]


def hood(suit, c: Cloth) -> Cloth:
    """A hood that is down: up round the neck, over, and lying on the back."""
    e = Edges(suit, c)
    neck = np.concatenate(e.kinds["neck"])
    centre = neck.mean(axis=0)
    ang = np.arctan2(neck[:, 0] - centre[0], -(neck[:, 2] - centre[2]))      # 0 at the back
    A = 96
    th = np.linspace(-np.pi, np.pi, A)
    ring = np.zeros((A, 3))
    for i, a in enumerate(th):
        d = np.abs((ang - a + np.pi) % (2 * np.pi) - np.pi)
        w = np.exp(-(d / 0.10) ** 2)
        ring[i] = (neck * w[:, None]).sum(axis=0) / w.sum()
    out = np.stack([np.sin(th), np.zeros(A), -np.cos(th)], axis=1)
    b = 0.5 * (1 + np.cos(th))
    back = b ** 1.6
    # the section, front and back: (out, up) in centimetres
    F = np.array([(-0.2, -1.0), (-0.3, 0.6), (-0.1, 1.9), (0.5, 2.5), (1.3, 2.4), (2.0, 1.6), (2.4, 0.5), (2.5, -0.6), (2.2, -1.5), (1.5, -2.0), (0.4, -1.7)])
    B = np.array([(-0.4, -0.5), (-0.3, 2.0), (0.4, 4.4), (1.8, 5.6), (3.8, 5.2), (5.8, 2.9), (7.4, -1.2), (8.2, -6.5), (7.6, -11.8), (5.4, -14.8), (2.4, -15.2)])
    K = 33
    s, si = np.linspace(0, 1, K), np.linspace(0, 1, len(F))
    from scipy.interpolate import CubicSpline
    f, g = CubicSpline(si, F)(s) / 100, CubicSpline(si, B)(s) / 100
    V = np.zeros((A, K, 3))
    for i in range(A):
        prof = f * (1 - back[i]) + g * back[i]
        # soft folds that die away at the seam
        fold = 0.0045 * np.sin(5 * th[i] + 6 * s) * np.sin(np.pi * s) + 0.003 * np.sin(11 * th[i] - 9 * s) * np.sin(np.pi * s) * back[i]
        # the pouch narrows to a rounded point down the back
        V[i] = ring[i] + out[i] * (prof[:, :1] + fold[:, None]) + np.array([0, 1.0, 0]) * prof[:, 1:]
        V[i, :, 0] *= 1 - 0.25 * back[i] * ramp(s, 0.55, 1.0)
    i, j = np.meshgrid(np.arange(A - 1), np.arange(K - 1), indexing="ij")
    i, j = i.ravel(), j.ravel()
    at = lambda i, j: i * K + j
    T = np.concatenate([np.stack([at(i, j), at(i, j + 1), at(i + 1, j + 1)], 1), np.stack([at(i, j), at(i + 1, j + 1), at(i + 1, j)], 1)])
    # laid out flat at its true size: round the neck across, over the hood down
    girth = np.concatenate([[0], np.linalg.norm(np.diff(V[:, K // 2], axis=0), axis=1).cumsum()])
    over = np.concatenate([[0], np.linalg.norm(np.diff(V[A // 2], axis=0), axis=1).cumsum()])
    uv = np.stack(np.broadcast_arrays(girth[:, None], over[None]), axis=2).reshape(-1, 2) + 10
    h = Cloth(V.reshape(-1, 3), T)
    if np.einsum("ij,ij->i", h.normals()[at(np.arange(A), 16)], out).mean() < 0:
        h.T = h.T[:, ::-1].copy()
    w = Welded(c).surface()
    lay = np.tile((s > 0.5) & (s < 0.92), A)
    under = Cloth(h.V[lay], np.zeros((0, 3), dtype=np.int64))
    push_out(under, geom.TriMesh(w.V, w.T), 0.004, passes=2)
    h.V[lay] = under.V
    smooth(h, iterations=3, lam=0.4)
    return fixed(suit, h, False, uv=uv)


def lengthen(c: Cloth, top: float, hem: float) -> None:
    """Let the skirt of a coat down to `hem`, from `top` on."""
    lo = float(c.V[:, 1].min())
    y = c.V[:, 1]
    below = np.clip(top - y, 0, None)
    c.V[:, 1] = y - below * ((lo - hem) / (top - lo))


# --------------------------------------------------------------------------
# detail, in metres
# --------------------------------------------------------------------------
class Sheet:
    """Everything about the garment at every texel of its image."""

    def __init__(self, suit, c: Cloth, solid: Cloth, size: int):
        self.suit, self.size = suit, size
        uv = np.stack([c.attrs["u"], c.attrs["v"]], axis=1)
        flat = c.attrs.get("plain", np.zeros(len(c.V)))
        T = c.T[(flat[c.T] == 0).all(axis=1)]
        a, b = uv[T[:, 1]] - uv[T[:, 0]], uv[T[:, 2]] - uv[T[:, 0]]
        det = a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]
        T, a, b, det = T[np.abs(det) > 1e-12], a[np.abs(det) > 1e-12], b[np.abs(det) > 1e-12], det[np.abs(det) > 1e-12]
        self.tri = -np.ones((size, size), dtype=np.int64)
        self.bary = np.zeros((size, size, 3), dtype=np.float32)
        P = uv * size - 0.5
        for i, t in enumerate(T):
            p, q, r = P[t]
            x0, y0 = np.maximum(np.floor(np.minimum(np.minimum(p, q), r)).astype(int) - 1, 0)
            x1, y1 = np.minimum(np.ceil(np.maximum(np.maximum(p, q), r)).astype(int) + 2, size)
            X, Y = np.meshgrid(np.arange(x0, x1), np.arange(y0, y1))
            d = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])
            v = ((X - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (Y - p[1])) / d
            w = ((q[0] - p[0]) * (Y - p[1]) - (X - p[0]) * (q[1] - p[1])) / d
            ok = (v > -0.08) & (w > -0.08) & (v + w < 1.08)
            self.tri[Y[ok], X[ok]] = i
            self.bary[Y[ok], X[ok]] = np.stack([1 - v - w, v, w], axis=-1)[ok]
        self.used = self.tri >= 0
        self.t, self.b = self.tri[self.used], self.bary[self.used].astype(np.float64)
        self.T = T
        w = Welded(c)
        self.normal = w.surface().normals()[w.ids]
        self.P = self.at(c.V)
        self.raw = self.at(np.stack([c.attrs[k] for k in RAW], axis=1))
        self.N = geom.unit(self.at(self.normal))
        self.arm = self.at(c.attrs["arm"])
        # tangents: metres per unit, and unit vectors, along u and up the image
        e1, e2 = c.V[T[:, 1]] - c.V[T[:, 0]], c.V[T[:, 2]] - c.V[T[:, 0]]
        tu = (e1 * b[:, 1:] - e2 * a[:, 1:]) / det[:, None]
        tv = (e2 * a[:, :1] - e1 * b[:, :1]) / det[:, None]
        self.lu, self.lv = np.linalg.norm(tu, axis=1)[self.t], np.linalg.norm(tv, axis=1)[self.t]
        self.right, self.up = geom.unit(tu)[self.t], -geom.unit(tv)[self.t]
        # how far inside its pattern piece each texel is: seams are where pieces meet
        self.metre = float(np.median(np.sqrt(self.lu * self.lv))) / size
        self.inset = ndi.distance_transform_edt(self.used)[self.used] * self.metre
        self.grain = self.at(uv) * size * self.metre
        self.edges = Edges(suit, solid)
        self.hem, self.cuff, self.neck = (self.edges.far(k, self.P) for k in ("hem", "cuff", "neck"))
        self.front = self.N[:, 2] > 0.1
        self.lean = np.zeros((len(self.t), 2))
        self.h = np.zeros(len(self.t))
        self.shade = np.ones(len(self.t))

    def at(self, values: np.ndarray) -> np.ndarray:
        v = values[self.T[self.t]]
        return np.einsum("ij,ij->i", v, self.b) if v.ndim == 2 else np.einsum("ijk,ij->ik", v, self.b)

    def image(self, values: np.ndarray, empty: float = 0.0) -> np.ndarray:
        out = np.full((self.size, self.size) + values.shape[1:], empty, dtype=np.float64)
        out[self.used] = values
        return out

    # -- things to put on it -------------------------------------------
    def creases(self, source: Source, amount, only=None) -> None:
        """Another garment's folds, carried over by where they are on the body."""
        c = source.cloth
        uv = np.stack([c.attrs["u"], c.attrs["v"]], axis=1)
        a, b = uv[c.T[:, 1]] - uv[c.T[:, 0]], uv[c.T[:, 2]] - uv[c.T[:, 0]]
        det = a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]
        det = np.where(np.abs(det) < 1e-12, 1e-12, det)
        raw = np.stack([c.attrs[k] for k in RAW], axis=1)
        e1, e2 = raw[c.T[:, 1]] - raw[c.T[:, 0]], raw[c.T[:, 2]] - raw[c.T[:, 0]]
        right = geom.unit((e1 * b[:, 1:] - e2 * a[:, 1:]) / det[:, None])
        up = -geom.unit((e2 * a[:, :1] - e1 * b[:, :1]) / det[:, None])
        img = source.normals()
        n = len(img)
        sel = np.arange(len(self.t)) if only is None else np.nonzero(only > 0.01)[0]
        amount = np.broadcast_to(amount, len(self.t)) * (1.0 if only is None else only)
        mesh = geom.TriMesh(raw, c.T)
        for part in np.array_split(sel, max(len(sel) // 60000, 1)):
            t, w, _ = mesh.closest(self.raw[part], k=6)
            where = np.einsum("ijk,ij->ik", uv[c.T[t]], w) * n - 0.5
            xy = np.stack([ndi.map_coordinates(img[..., k], [where[:, 1], where[:, 0]], order=1, mode="nearest") for k in (0, 1)], axis=1)
            d = right[t] * xy[:, :1] + up[t] * xy[:, 1:]
            self.lean[part] += np.stack([np.einsum("ij,ij->i", d, self.right[part]), np.einsum("ij,ij->i", d, self.up[part])], axis=1) * amount[part, None]

    def stitch(self, far, at: float, along=None, gauge: float = 0.0045) -> None:
        """A row of stitches `at` metres from an edge: the cloth pulls in under
        it, and each thread stands up."""
        line = np.exp(-(((far - at) / 0.0016) ** 2))
        self.h -= 0.0008 * line
        self.shade *= 1 - 0.09 * line
        if along is not None:
            self.h += 0.0006 * line * ramp(np.cos(2 * np.pi * along / gauge), -0.2, 0.5)

    def seam(self, far, deep: float = 0.0011, wide: float = 0.0026) -> None:
        line = np.exp(-((far / wide) ** 2))
        self.h -= deep * line
        self.shade *= 1 - 0.22 * line

    def ribs(self, inside, along, pitch: float = 0.0055, deep: float = 0.0011) -> None:
        wave = np.cos(2 * np.pi * along / pitch)
        self.h += inside * deep * 0.5 * wave
        self.shade *= 1 - inside * 0.16 * (0.5 - 0.5 * wave)

    def round_neck(self):
        c = np.concatenate(self.edges.kinds["neck"]).mean(axis=0)
        a = np.arctan2(self.P[:, 0] - c[0], self.P[:, 2] - c[2])
        return a * 0.468 / (2 * np.pi)

    def round_torso(self):
        """Distance round the body at this height, near enough for ribbing."""
        z = self.suit.torso_z
        a = np.arctan2(self.P[:, 0], (self.P[:, 2] - z) * 1.25)
        table = np.linspace(-np.pi, np.pi, 721)
        hem = np.concatenate(self.edges.kinds["hem"])
        ha = np.arctan2(hem[:, 0], (hem[:, 2] - z) * 1.25)
        o = np.argsort(ha)
        x, zz = (np.interp(table, ha[o], hem[o, k], period=2 * np.pi) for k in (0, 2))
        x, zz = ndi.gaussian_filter1d(x, 4, mode="wrap"), ndi.gaussian_filter1d(zz, 4, mode="wrap")
        s = np.concatenate([[0], np.hypot(np.diff(x), np.diff(zz)).cumsum()])
        s *= max(round(s[-1] / 0.195), 1) * 0.195 / s[-1]     # whole ribs, of any gauge used here
        return np.interp(a, table, s)

    def round_arm(self):
        out = np.zeros(len(self.P))
        for s, sign in (("l", 1.0), ("r", -1.0)):
            m = self.P[:, 0] * sign > 0
            a, b = self.suit.elbow[s], self.suit.wrist[s]
            d = geom.unit(b - a)
            i = geom.unit(np.cross(d, [0, 0, 1.0]))
            j = np.cross(d, i)
            r = self.P[m] - a
            out[m] = np.arctan2(r @ j, r @ i) * 0.234 / (2 * np.pi)
        return out

    def patch(self, shape, high: float = 0.0016, edge: float = 0.0018) -> None:
        """Something sewn on: `shape` is metres inside its outline."""
        self.h += high * ramp(shape, -edge, edge)
        self.shade *= 1 - 0.20 * np.exp(-(((shape + edge) / 0.0028) ** 2))

    # -- and out -------------------------------------------------------
    def finish(self, path: str, hollow, relief: float = 1.0) -> int:
        H = self.image(self.h)
        near = ndi.distance_transform_edt(~self.used, return_distances=False, return_indices=True)
        H = H[tuple(near)]
        gx = (np.roll(H, -1, 1) - np.roll(H, 1, 1))[self.used] * 0.5 * self.size / np.maximum(self.lu, 1e-6)
        gy = (np.roll(H, 1, 0) - np.roll(H, -1, 0))[self.used] * 0.5 * self.size / np.maximum(self.lv, 1e-6)
        lean = self.lean * relief - np.stack([gx, gy], axis=1)
        lean /= np.maximum(np.linalg.norm(lean, axis=1, keepdims=True) / 0.92, 1.0)
        # folds hold a little shadow: light where the surface opens, dark where it closes
        L = self.image(lean)[tuple(near)]
        L = np.stack([ndi.gaussian_filter(L[..., k], 1.2) for k in (0, 1)], axis=2)
        curve = ndi.sobel(L[..., 0], axis=1) - ndi.sobel(L[..., 1], axis=0)
        curve = ndi.gaussian_filter(curve, 1.5)[self.used]
        shade = self.shade * np.clip(1 + 0.22 * curve, 0.72, 1.12) * self.at(hollow)
        img = detail.pack(self.image(lean * 0.5 + 0.5, 0.5), self.image(shade), self.used)
        img[ndi.distance_transform_edt(~self.used) > 10] = (0.5, 0.5, 0.8)
        k = int(np.ceil(PLAIN * self.size)) + 1
        img[:k, :k] = (0.5, 0.5, 0.8)
        return detail.save(path, img, 78 if self.size > 1024 else 88)


def hollows(suit, c: Cloth) -> np.ndarray:
    """How open to the sky each vertex is: armpits, under a collar, inside a hood."""
    w = Welded(c)
    s = w.surface()
    n = s.normals()
    rng = np.random.default_rng(3)
    body = suit.body
    pts = []
    for V, T in ((s.V, s.T), (body.P, body.tris)):
        for _ in range(6):
            r = rng.dirichlet((1, 1, 1), len(T))
            pts.append(np.einsum("ijk,ij->ik", V[T], r))
    pts = np.concatenate(pts)
    cell, lit, total = 0.006, np.zeros(len(s.V)), np.zeros(len(s.V))
    k = np.arange(64) + 0.5
    phi, th = np.arccos(1 - 2 * k / 64), np.pi * (1 + 5 ** 0.5) * k
    for d in np.stack([np.cos(th) * np.sin(phi), np.cos(phi), np.sin(th) * np.sin(phi)], axis=1):
        side = geom.unit(np.cross(d, [0.3, 0.9, 0.2]))
        up = np.cross(d, side)
        key = lambda P: (np.round(P @ side / cell).astype(int) + 500, np.round(P @ up / cell).astype(int) + 500)
        depth = np.full((1000, 1000), -np.inf)
        np.maximum.at(depth, key(pts), pts @ d)
        cosine = np.maximum(n @ d, 0)
        p = s.V + n * 0.008
        lit += cosine * (depth[key(p)] < p @ d + 0.012)
        total += cosine
    open_ = lit / np.maximum(total, 1e-6)
    out = Cloth(np.repeat(open_[:, None], 3, axis=1), s.T)
    e = np.concatenate([s.T[:, [0, 1]], s.T[:, [1, 2]], s.T[:, [2, 0]]])
    v = open_
    for _ in range(3):
        acc, deg = v.copy(), np.ones(len(v))
        for a, b in ((0, 1), (1, 0)):
            np.add.at(acc, e[:, a], v[e[:, b]])
            np.add.at(deg, e[:, a], 1)
        v = acc / deg
    del out
    return (0.55 + 0.45 * ramp(v, 0.1, 0.95))[w.ids]


# --------------------------------------------------------------------------
# the templates
# --------------------------------------------------------------------------
UPPER_V = 0.43      # the lower part of most source sheets is a pair of jeans


class Tops:
    def __init__(self, suit):
        self.suit = suit
        shirts05 = np.array([(0.905, 0.60), (0.635, 0.845), (0.705, 0.405), (0.11, 0.80)])
        self.tee06 = Source(suit, "male_casualsuit06", lambda uv, n, p: n != 428)
        self.long02 = Source(suit, "male_casualsuit02", lambda uv, n, p: n != 428, fine=True)
        self.shirt03 = Source(suit, "male_casualsuit03", lambda uv, n, p: n != 428, fine=True, collar=0.09)
        self.jacket05 = Source(suit, "male_casualsuit05", lambda uv, n, p: n != 428 and np.hypot(*(np.array([uv[0], 1 - uv[1]]) - shirts05).T).min() > 0.035, fine=True, collar=0.15)
        # its shirt cuffs are 35-64 quads each, its collar and tie 519 and 143
        self.suit01 = Source(suit, "male_elegantsuit01", lambda uv, n, p: n in (887, 759, 1453, 452, 512, 544, 28, 35) and not (n == 35 and abs(p[0]) > 0.1), collar=-9.0)
        self.worn01 = Source(suit, "male_casualsuit01", lambda uv, n, p: n in (2000, 896, 850))

    # each returns (cloth, meta, painter)
    def tee(self, hem=None, sleeves=True, neck=None, out=0.004, loose=0.55):
        s = self.suit
        c = self.tee06.cloth.copy()
        c = trim(s, c)
        ease(s, c, out, loose, relax=2, arms=0.008)
        if hem:
            c = clip(c, np.where(c.attrs["arm"] > 0.4, 1.0, (c.V[:, 1] - hem) * 4))
        if not sleeves:
            c = cut_sleeves(s, c)
        if not neck:
            even(s, c)
        if neck:
            at, radius = neck
            c = clip(c, np.linalg.norm(c.V - (s.ctx.joint("neck_01") + np.asarray(at)), axis=1) - radius)
        c = biggest(c)
        even(s, c)

        def paint(k: Sheet):
            k.creases(self.tee06, 1.4)
            k.seam(k.inset, 0.0008)
            for far, round_ in ((k.hem, k.round_torso()), (k.cuff, k.round_arm())):
                k.stitch(far, 0.017, round_)
                k.stitch(far, 0.021, round_)
            band = 0.016 if sleeves else 0.010
            k.ribs(1 - ramp(k.neck, band - 0.001, band), k.round_neck(), 0.0045, 0.0007)
            k.h += 0.0008 * (1 - ramp(k.neck, band, band + 0.002))
            k.stitch(k.neck, band + 0.0035, k.round_neck())
        return c, paint

    def knit(self, out, loose, rib, taper=0.0, relax=5):
        c = trim(self.suit, self.long02.cloth.copy())
        ease(self.suit, c, out, loose, relax=relax, taper=taper, gather=rib * 1.5 if rib else 0.0)
        even(self.suit, c)
        return c

    def folds(self, k: Sheet, amount: float):
        sleeve = ramp(k.arm, 0.35, 0.65)
        k.creases(self.tee06, amount, 1 - sleeve)
        k.creases(self.worn01, amount * 0.75, sleeve)

    def longsleeve(self):
        c = self.knit(0.004, 0.5, 0.0, taper=0.03, relax=2)

        def paint(k):
            self.folds(k, 1.3)
            k.seam(k.inset, 0.0008)
            k.stitch(k.hem, 0.018, k.round_torso())
            k.ribs(1 - ramp(k.cuff, 0.024, 0.025), k.round_arm(), 0.0045, 0.0007)
            k.stitch(k.cuff, 0.027)
            k.ribs(1 - ramp(k.neck, 0.017, 0.018), k.round_neck(), 0.0045, 0.0007)
            k.stitch(k.neck, 0.021, k.round_neck())
        return c, paint

    def sweater(self):
        c = self.knit(0.013, 0.75, 0.065)

        def paint(k):
            self.folds(k, 0.8)
            k.seam(k.inset, 0.0012, 0.004)
            rib = np.maximum.reduce([1 - ramp(k.hem, 0.060, 0.064), 1 - ramp(k.cuff, 0.060, 0.064), 1 - ramp(k.neck, 0.024, 0.027)])
            along = np.where(k.neck < 0.04, k.round_neck(), np.where(k.arm > 0.5, k.round_arm(), k.round_torso()))
            k.ribs(rib, along, 0.0078, 0.0022)
            for far, at in ((k.hem, 0.064), (k.cuff, 0.064), (k.neck, 0.027)):
                k.seam(np.abs(far - at), 0.0009, 0.003)
            # stocking stitch: columns of little Vs, up the body and along the arm
            # (pieces are cut on the grain, so it runs straight on the sheet)
            down, wale = k.grain[:, 1], k.grain[:, 0] / 0.0070
            f = wale - np.floor(wale)
            tilt = down / 0.0052 + 1.1 * np.abs(f - 0.5) * 2
            loop = np.sqrt(np.clip(np.sin(np.pi * np.abs(f * 2 % 1)), 0, 1)) * (0.62 + 0.38 * np.cos(2 * np.pi * tilt))
            k.h += (1 - rib) * 0.0011 * loop
            k.shade *= 1 - (1 - rib) * 0.20 * (1 - loop)
        return c, paint

    def hoodie(self):
        s = self.suit
        body = self.knit(0.015, 0.85, 0.07)
        up = hood(s, body)
        body.attrs["plain"] = np.zeros(len(body.V))
        y = np.linspace(0, 1, 26)
        neck = np.concatenate(Edges(s, body).kinds["neck"])
        low = neck[np.argmax(neck[:, 2])]
        cords = []
        w = Welded(body).surface()
        surface = geom.TriMesh(w.V, w.T)
        for side, long in ((1, 0.185), (-1, 0.170)):
            path = np.stack([side * (0.030 + 0.010 * np.sin(2.2 * y)), low[1] + 0.012 - long * y, np.full(26, low[2] + 0.03)], axis=1)
            _, _, q = surface.closest(path, k=12)
            path[:, 2] = np.maximum(q[:, 2] + 0.0045, low[2] + 0.024 * (1 - ramp(y, 0.0, 0.25)))
            path[:, 2] = ndi.gaussian_filter1d(path[:, 2], 1.5, mode="nearest")
            cords.append(fixed(s, tube(path, 0.0027), False))
            cords.append(fixed(s, tube(path[-3:] + [0, -0.004, 0], 0.0036), False))
        c = merge([body, up, *cords])
        front = Edges(s, body)
        hem_y = np.concatenate(front.kinds["hem"])[:, 1].mean()

        def paint(k):
            self.folds(k, 1.0)
            k.creases(self.jacket05, 0.25, ramp(k.arm, 0.35, 0.65))
            k.seam(k.inset, 0.0013, 0.004)
            is_hood = k.raw[:, 1] * 0
            rib = np.maximum(1 - ramp(k.hem, 0.064, 0.067), 1 - ramp(k.cuff, 0.062, 0.065))
            k.ribs(rib, np.where(k.arm > 0.5, k.round_arm(), k.round_torso()), 0.0065, 0.0018)
            for far, at in ((k.hem, 0.067), (k.cuff, 0.065)):
                k.seam(np.abs(far - at), 0.0011, 0.003)
                k.stitch(far, at + 0.007)
            # the pouch pocket: a flat-topped shape with its hands' corners cut away
            x, h = np.abs(k.P[:, 0]), k.P[:, 1] - hem_y - 0.068
            inside = np.minimum.reduce([0.150 - x, 0.185 - h, (0.225 - x * 1.0 - (h - 0.05) * 0.62) / 1.18, h + 0.02])
            inside = np.where(k.front & (k.arm < 0.5), inside, -1)
            k.patch(inside, 0.0032, 0.0022)
            k.stitch(inside, 0.007)
            del is_hood
        return c, paint

    def shirt(self):
        s = self.suit
        c = self.shirt03.cloth.copy()
        ease(s, c, 0.004, 0.6, taper=0.03, collar=True)
        c.attrs["plain"] = np.zeros(len(c.V))
        ys = np.arange(float(np.concatenate(Edges(s, c).kinds["hem"])[:, 1].min()) + 0.10, s.y_chest + 0.085, 0.082)
        P, N = front_points(c, ys)
        made = [c]
        for p, n in zip(P, N):
            made.append(fixed(s, button(p + n * 0.0006, n), True, hangs_from(c, p)))
        c = merge(made)

        def paint(k):
            k.creases(self.shirt03, 1.0)
            k.creases(self.worn01, 0.55, 1 - ramp(k.arm, 0.35, 0.65))
            x = k.P[:, 0]
            front = k.front & (k.arm < 0.5) & (k.P[:, 1] < s.y_chest + 0.10)
            k.seam(k.inset, 0.0009, 0.0022)
            strip = np.where(front, 0.0165 - np.abs(x), -1)
            k.patch(strip, 0.0013)
            k.stitch(strip, 0.0045, k.P[:, 1])
            for far, at in ((k.hem, 0.010), (k.cuff, 0.006), (k.neck, 0.006)):
                k.stitch(far, at)
            k.patch(0.062 - k.cuff, 0.0012)
            k.stitch(k.cuff, 0.056, k.round_arm())
            # one chest pocket, on the wearer's left
            y0 = s.y_chest - 0.045
            px, py = x - 0.088, k.P[:, 1] - y0
            pocket = np.minimum.reduce([0.047 - np.abs(px), 0.052 - py, py + 0.056 - 0.24 * np.abs(px)])
            k.patch(np.where(front, pocket, -1), 0.0014)
            k.stitch(np.where(front, pocket, -1), 0.0045, x + k.P[:, 1])
            k.stitch(np.where(front & (pocket > 0), 0.058 - py, -1), 0.020, x)
        return c, paint

    def jacket(self):
        s = self.suit
        c = self.jacket05.cloth.copy()
        ease(s, c, 0.006, 0.3, taper=0.0, collar=True)
        slim_sleeves(s, c, 0.16)
        # the lower pockets and their flaps stop short of the front: lap them over the gap
        e = np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]]])
        _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(c.V),) * 2), directed=False)
        for i in np.unique(lab):
            q = c.V[lab == i]
            if q[:, 2].min() > s.torso_z and q[:, 1].min() > s.y_waist - 0.30 and np.ptp(q[:, 1]) < 0.14 and q[:, 1].max() < s.y_underbust - 0.05:
                x = np.abs(q[:, 0])
                c.V[lab == i, 0] -= np.sign(q[:, 0]) * 0.006 * (1 - ramp(x, x.min(), x.min() + 0.02))
                c.V[lab == i, 2] += 0.0015
        # it is modelled hanging open: draw the fronts together, one over the other
        self._close(c, 0.043)
        c.attrs["plain"] = np.zeros(len(c.V))
        made = [c]
        P, N = front_points(c, s.y_chest - 0.075 - 0.085 * np.arange(4), x=0.012)
        for p, n in zip(P, N):
            made.append(fixed(s, button(p + n * 0.001, n, r=0.0075), True, hangs_from(c, p)))
        c = merge(made)

        def paint(k):
            k.creases(self.jacket05, 1.15)
            k.creases(self.worn01, 0.45)
            k.seam(k.inset, 0.0014, 0.003)
            k.stitch(k.inset, 0.006, k.P[:, 1] + k.P[:, 0])
            for far in (k.hem, k.cuff):
                k.stitch(far, 0.022, k.P[:, 0] + k.P[:, 2])
        return c, paint

    def _suit_jacket(self):
        s = self.suit
        c = self.suit01.cloth.copy()
        small = np.zeros(len(c.V), dtype=bool)
        n = len(c.V)
        e = np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]]])
        _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
        for i in np.unique(lab):
            small[lab == i] = np.ptp(c.V[lab == i], axis=0).max() < 0.03
        T = c.T
        c.T = T[~small[T[:, 0]]]
        return close_holes(c.compact(), 0.14)

    def blazer(self):
        """The suit jacket as it was cut: lapels, two buttons, welt pockets."""
        s = self.suit
        c = self._suit_jacket()
        ease(s, c, 0.007, 0.25, taper=0.02, settle=0.8, collar=True)
        slim_sleeves(s, c, 0.10)
        lengthen(c, s.y_waist - 0.06, s.y_crotch - 0.015)
        hem = np.concatenate([p for p in loops(c)])[:, 1]
        c = clip(c, c.V[:, 1] - (float(hem[hem < hem.min() + 0.08].max()) + 0.004))
        self._vent(c)
        c = self._front_line(c, s.y_underbust - 0.01)
        c = self._lap(c)
        c.attrs["plain"] = np.zeros(len(c.V))
        made = [c, self._backing(c)]
        P, N = front_points(c, [s.y_waist + 0.02, s.y_waist - 0.085], x=0.004)
        for p, m in zip(P, N):
            made.append(fixed(s, button(p + m * 0.0016, m, r=0.0095), True, hangs_from(c, p)))
        c = merge(made)

        def paint(k):
            k.creases(self.tee06, 0.35, 1 - ramp(k.arm, 0.35, 0.65))
            k.creases(self.worn01, 0.45, ramp(k.arm, 0.35, 0.65))
            k.seam(k.inset, 0.0010, 0.0026)
            x, y = np.abs(k.P[:, 0]), k.P[:, 1] - (s.y_hip + 0.075)
            body = k.front & (k.arm < 0.5)
            k.patch(np.where(body, np.minimum(0.068 - np.abs(x - 0.118), 0.022 - np.abs(y + (x - 0.12) * 0.10)), -1), 0.0016)
            bx, by = k.P[:, 0] - 0.098, k.P[:, 1] - (s.y_chest - 0.045)
            k.patch(np.where(body, np.minimum(0.045 - np.abs(bx), 0.011 - np.abs(by - bx * 0.12)), -1), 0.0012)
        return c, paint

    def bomber(self):
        """A plain zipped jacket: ribbed collar, cuffs and waistband, no pockets on show."""
        s = self.suit
        c = self.knit(0.013, 0.55, 0.05, taper=0.02, relax=6)
        c = clip(c, np.where(c.V[:, 2] > s.torso_z, np.abs(c.V[:, 0]) - 0.0015, 1.0))
        slim_sleeves(s, c, 0.05)
        c.attrs["plain"] = np.zeros(len(c.V))
        # the front is one pattern piece with the shoulders: say outright which side is which
        c.attrs["side"] = np.where((c.V[:, 2] > s.torso_z) & (c.attrs["arm"] < 0.5), np.sign(c.V[:, 0]), 0.0)
        made = [c]
        ys = np.linspace(float(c.V[:, 1].min()) + 0.012, s.y_chest + 0.09, 44)
        P, N = front_points(c, ys, x=0.004)
        for sign in (1.0, -1.0):
            path = np.stack([np.full(len(P), 0.0022 * sign), P[:, 1], P[:, 2] + 0.0022], axis=1)
            zip_ = fixed(s, tube(path, 0.0026), True)
            zip_.attrs["side"] = np.full(len(zip_.V), sign)
            made.append(zip_)
        c = merge(made)

        def paint(k):
            self.folds(k, 0.8)
            k.seam(k.inset, 0.0012, 0.003)
            k.ribs(1 - ramp(k.hem, 0.054, 0.056), k.round_torso(), 0.006, 0.0014)
            k.ribs(1 - ramp(k.cuff, 0.054, 0.056), k.round_arm(), 0.006, 0.0014)
            k.ribs(1 - ramp(k.neck, 0.030, 0.032), k.round_neck(), 0.006, 0.0012)
            tape = np.where(k.front & (k.arm < 0.5), np.abs(np.abs(k.P[:, 0]) - 0.017), 1)
            k.stitch(np.where(tape < 1, tape + 1, 9), 1.0, k.P[:, 1])
        return c, paint

    def coat(self):
        s = self.suit
        c = self._suit_jacket()
        ease(s, c, 0.012, 0.7, taper=-0.08, settle=0.8, collar=True)
        slim_sleeves(s, c, 0.15)
        lengthen(c, s.y_waist - 0.06, s.y_knee + 0.05)
        hem = np.concatenate([p for p in loops(c)])[:, 1]
        level = float(hem[hem < hem.min() + 0.08].max()) + 0.004
        print(f"  coat hem {hem.min():.3f} cut at {level:.3f}")
        c = clip(c, c.V[:, 1] - level)
        self._vent(c)
        c = self._front_line(c, s.y_chest + 0.035)
        c = self._lap(c)
        c.attrs["plain"] = np.zeros(len(c.V))
        made = [c, self._backing(c)]
        P, N = front_points(c, [s.y_waist + 0.025, s.y_waist - 0.085, s.y_waist - 0.195], x=0.012)
        for p, m in zip(P, N):
            b = fixed(s, button(p + m * 0.001, m, r=0.0115), True, hangs_from(made[0], p))
            made.append(b)
        c = merge(made)

        def paint(k):
            k.creases(self.jacket05, 0.9, ramp(k.arm, 0.35, 0.65))
            k.creases(self.tee06, 0.6, 1 - ramp(k.arm, 0.35, 0.65))
            k.creases(self.worn01, 0.30, ramp(k.arm, 0.35, 0.65))
            k.seam(k.inset, 0.0012, 0.003)
            for far in (k.hem, k.cuff):
                k.stitch(far, 0.030)
            x, y = np.abs(k.P[:, 0]), k.P[:, 1] - (s.y_hip + 0.055)
            slope = y + (x - 0.12) * 0.18
            flap = np.where(k.front & (k.arm < 0.5), np.minimum(0.075 - np.abs(x - 0.125), 0.028 - np.abs(slope)), -1)
            k.patch(flap, 0.0022, 0.002)
            back = np.where((k.N[:, 2] < -0.2) & (k.P[:, 1] < s.y_hip), np.abs(k.P[:, 0]), 1)
            k.seam(back, 0.003, 0.004)
        return c, paint

    def _lap(self, c: Cloth) -> Cloth:
        """The left front laps over the right one, clear of it."""
        s = self.suit
        lap = 1 - ramp(np.abs(c.V[:, 0]), 0.045, 0.10)
        lap *= 1 - ramp(c.V[:, 1], s.y_chest - 0.02, s.y_chest + 0.08)
        side = fronts(s, c)
        c.V[:, 2] += np.where(side > 0, 0.007, np.where(side < 0, -0.005, 0)) * lap
        with Welded(c) as w:
            smooth(w, iterations=2, lam=0.4)
        # a placket is interfaced: flat, whatever the cloth beside it does
        flat = c.copy()
        with Welded(flat) as w:
            smooth(w, iterations=14, lam=0.5)
        band = (1 - ramp(np.abs(c.V[:, 0]), 0.03, 0.075)) * (1 - ramp(c.V[:, 1], s.y_chest, s.y_chest + 0.06)) * (side != 0)
        c.V[:, 2] += (flat.V[:, 2] - c.V[:, 2]) * band
        return c

    def _front_line(self, c: Cloth, top: float, over: float = 0.016) -> Cloth:
        """Cut each front along one clean line below `top`, `over` past the
        middle, instead of where the model's own edge wanders."""
        for _ in range(3):
            self._straighten(c, top + 0.04)
        side = fronts(self.suit, c)
        x = c.V[:, 0] * side
        y = c.V[:, 1]
        levels = np.arange(float(y.min()), top + 0.13, 0.01)
        line = {}
        for sign in (1.0, -1.0):
            m = side == sign
            inner = np.array([x[m & (np.abs(y - l) < 0.012)].min(initial=np.inf) for l in levels])
            ok = np.isfinite(inner)
            inner = np.interp(levels, levels[ok], inner[ok])
            line[sign] = ndi.gaussian_filter1d(ndi.maximum_filter1d(inner, 5, mode="nearest"), 5, mode="nearest") + 0.0015
            # bring that line to its place, the cloth behind following
            here = np.interp(y[m], levels, line[sign])
            move = (-over - here) * (1 - ramp(x[m] - here, 0.0, 0.11)) * (1 - ramp(y[m], top - 0.05, top + 0.05))
            c.V[m, 0] += sign * move
            # and let it hang plumb: not in and out over the chest and hip
            z = np.array([c.V[m & (np.abs(y - l) < 0.012) & (x < i + 0.012), 2].mean() if (m & (np.abs(y - l) < 0.012) & (x < i + 0.012)).any() else np.nan
                          for l, i in zip(levels, line[sign])])
            good = np.isfinite(z)
            z = np.interp(levels, levels[good], z[good])
            soft = ndi.gaussian_filter1d(ndi.maximum_filter1d(z, 7, mode="nearest"), 8, mode="nearest")
            c.V[m, 2] += np.interp(y[m], levels, soft - z) * (1 - ramp(x[m] - here, 0.01, 0.07)) * (1 - ramp(y[m], top, top + 0.08))
            print(f"  front edge {sign:+.0f}: {line[sign].min():+.3f} to {line[sign].max():+.3f}")
        f = np.ones(len(x))
        for sign in (1.0, -1.0):
            m = side == sign
            f[m] = x[m] - np.interp(y[m], levels, line[sign]) + 0.05 * ramp(y[m], top, top + 0.05)
        c = without_scraps(clip(c, f))
        rim = c.V[c.boundary_verts()][:, 1]
        return clip(c, c.V[:, 1] - (np.percentile(rim[rim < rim.min() + 0.035], 90) + 0.001))

    def _backing(self, c: Cloth) -> Cloth:
        """A strip behind the back vent, so that parting it shows cloth."""
        s = self.suit
        back = c.V[c.V[:, 2] < s.torso_z - 0.03]
        lo, hi = float(c.V[:, 1].min()) + 0.006, s.y_hip + 0.03
        X, Y = np.meshgrid(np.linspace(-0.055, 0.055, 9), np.linspace(hi, lo, 16))
        near = cKDTree(back[:, :2])
        d, i = near.query(np.stack([X.ravel(), Y.ravel()], axis=1), k=6)
        Z = back[i, 2].max(axis=1).reshape(X.shape)
        Z = ndi.gaussian_filter(Z, 1.2, mode="nearest") + 0.006
        V = np.stack([X, Y, Z], axis=2).reshape(-1, 3)
        a = np.arange(16 * 9).reshape(16, 9)
        p, q, r, t = a[:-1, :-1].ravel(), a[:-1, 1:].ravel(), a[1:, :-1].ravel(), a[1:, 1:].ravel()
        return fixed(s, Cloth(V, np.concatenate([np.stack([p, q, r], 1), np.stack([q, t, r], 1)])), False)

    def _vent(self, c: Cloth) -> None:
        """Bring the two sides of the back vent together."""
        s = self.suit
        edge = np.concatenate([p for p in loops(c)])
        edge = edge[(edge[:, 2] < s.torso_z) & (np.abs(edge[:, 0]) < 0.06) & (edge[:, 1] < s.y_waist) & (edge[:, 1] > c.V[:, 1].min() + 0.02)]
        if not len(edge):
            return
        o = np.argsort(edge[:, 1])
        wide = ndi.maximum_filter1d(np.abs(edge[o, 0]), 25)
        half = np.interp(c.V[:, 1], edge[o, 1], ndi.gaussian_filter1d(wide, 25), right=0.0) * 1.15 + 0.001
        x = np.abs(c.V[:, 0])
        back = c.V[:, 2] < s.torso_z
        side = np.sign(c.V[:, 0])
        c.V[:, 0] -= np.where(back, side * np.minimum(half, x) * (1 - ramp(x, half, half + 0.08)), 0)
        # one side laps under the other, or a body wider at the hip parts them
        under = np.where(back & (side < 0), ramp(half, 0.001, 0.006) * (1 - ramp(np.abs(c.V[:, 0]), 0.0, 0.10)), 0)
        c.V[:, 0] += 0.034 * under
        c.V[:, 2] += 0.006 * under

    def _straighten(self, c: Cloth, top: float) -> None:
        """Lay the edge of each front below the collar on one even line."""
        side = fronts(self.suit, c)
        y0 = float(c.V[:, 1].min())
        levels = np.arange(y0, top + 0.10, 0.002)
        for sign in (1.0, -1.0):
            T = c.T[(side[c.T] == sign).all(axis=1)]
            if not len(T):
                continue
            a = c.V[np.concatenate([T[:, 0], T[:, 1], T[:, 2]])]
            b = c.V[np.concatenate([T[:, 1], T[:, 2], T[:, 0]])]
            p = np.concatenate([a + (b - a) * t for t in np.linspace(0, 1, 12)])
            k = np.round((p[:, 1] - y0) / 0.002).astype(int)
            ok = (k >= 0) & (k < len(levels)) & (p[:, 2] > self.suit.torso_z)
            inner = np.full(len(levels), np.inf)
            np.minimum.at(inner, k[ok], p[ok, 0] * sign)
            good = np.isfinite(inner)
            inner = np.interp(levels, levels[good], inner[good])
            line = ndi.gaussian_filter1d(ndi.percentile_filter(inner, 15, size=75, mode="nearest"), 16, mode="nearest")
            mine = (side == sign) & (c.V[:, 1] < top + 0.09)
            y, x = c.V[mine, 1], c.V[mine, 0] * sign
            here = np.interp(y, levels, inner)
            move = (np.interp(y, levels, line) - here) * (1 - ramp(x - here, 0.0, 0.09)) * (1 - ramp(y, top, top + 0.08))
            c.V[mine, 0] += sign * move

    def _close(self, c: Cloth, by: float) -> None:
        side = fronts(self.suit, c)
        w = np.abs(side)
        s = self.suit
        x = np.abs(c.V[:, 0])
        # past the middle at the hem, not at all by the collar
        by = by * (1 + 0.8 * (1 - ramp(c.V[:, 1], c.V[:, 1].min(), s.y_waist + 0.08)))
        near = 1 - ramp(x, 0.02, 0.15)
        low = 1 - ramp(c.V[:, 1], s.y_chest - 0.05, s.y_chest + 0.10)
        c.V[:, 0] -= side * by * near * low
        c.V[:, 2] += np.where(side > 0, 0.004, 0.0) * near * low * w


def fronts(suit, c: Cloth) -> np.ndarray:
    """+1 on the wearer's left front, -1 on the right one, 0 elsewhere: by which
    pattern piece it is, since the two overlap."""
    if "side" in c.attrs:
        return np.sign(np.round(c.attrs["side"]))
    n = len(c.V)
    e = np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]]])
    _, lab = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    out = np.zeros(n)
    raw = np.stack([c.attrs[k] for k in RAW], axis=1)
    for i in np.unique(lab):
        p = c.V[lab == i]
        q = raw[lab == i]
        plain = np.ptp(q, axis=0).max() < 0.03 or c.attrs.get("plain", np.zeros(n))[lab == i].max() > 0
        if plain and p[:, 2].max() < suit.torso_z:      # the strip behind the vent
            continue
        if plain and np.ptp(p[:, 1]) > 0.2:             # half a zip
            out[lab == i] = np.sign(p[:, 0].mean())
            continue
        m = q.mean(axis=0)
        if plain:                         # a button goes with the front that laps over
            out[lab == i] = 1.0
        elif m[2] > suit.torso_z and abs(m[0]) > 0.012 and np.ptp(p[:, 0]) < 0.30 and np.abs(q[:, 0]).min() < 0.10:
            out[lab == i] = np.sign(m[0])
    return out


SPECS = {
    # name: slot, label, layer, image size, thickness of the edge
    "tank": ("top", "Tank top", 2, 1024, 0.0016),
    "tee": ("top", "T-shirt", 2, 1024, 0.0018),
    "crop": ("top", "Crop top", 2, 1024, 0.0018),
    "longsleeve": ("top", "Long-sleeve top", 2, 1024, 0.0018),
    "shirt": ("top", "Shirt", 2, 1024, 0.0014),
    "sweater": ("top", "Sweater", 2, 1024, 0.0050),
    "hoodie": ("top", "Hoodie", 3, 1024, 0.0050),
    "jacket": ("outer", "Jacket", 4, 1024, 0.0035),
    "coat": ("outer", "Coat", 4, 1024, 0.0045),
    "blazer": ("outer", "Blazer", 4, 1024, 0.0026),
    "bomber": ("outer", "Zip jacket", 4, 1024, 0.0040),
}
TRIM = {"jacket": "#3A3833", "blazer": "#26221F", "bomber": "#8C8A84", "shirt": "#E4DFD4", "coat": "#2A2422"}


def build(suit) -> dict[str, tuple[Cloth, dict]]:
    """name -> (one closed surface, meta). `finish_part` puts the pieces back."""
    t = Tops(suit)
    made = {
        "tank": lambda: t.tee(sleeves=False, neck=((0.0, 0.020, 0.040), 0.118), loose=0.3),
        "tee": t.tee,
        "crop": lambda: t.tee(hem=suit.y_waist + 0.03, loose=0.35),
        "longsleeve": t.longsleeve, "shirt": t.shirt, "sweater": t.sweater, "hoodie": t.hoodie,
        "jacket": t.jacket, "coat": t.coat, "blazer": t.blazer, "bomber": t.bomber,
    }
    out = {}
    for name, (slot, label, layer, size, thick) in SPECS.items():
        c, paint = made[name]()
        if "plain" not in c.attrs:
            c.attrs["plain"] = np.zeros(len(c.V))
        solid = c
        c = rim(c, thick)
        flat = c.attrs["plain"] > 0
        c.attrs["u"][flat] = c.attrs["v"][flat] = 0.0
        body = c.attrs["plain"] == 0
        lay = Cloth(c.V, c.T[body[c.T].all(axis=1)], c.attrs)
        repack(lay)
        c.attrs = lay.attrs
        c.attrs["u"][flat] = c.attrs["v"][flat] = PLAIN / 2
        w = Welded(c)
        meta = {"slot": slot, "label": label, "layer": layer, "detail": {"map": f"cloth_{name}"},
                "shell": {"cloth": c, "solid": solid, "ids": w.ids, "paint": paint, "size": size}}
        if name in TRIM:
            meta["detail"].update(trim=TRIM[name], trimRoughness=0.35)
        if name == "coat":
            meta["skirt"] = True
        out[name] = (w.surface(), meta)
    return out


def finish_part(suit, name: str, c: Cloth, shell: dict, meta: dict) -> dict:
    """The Part fields for one of these garments, after layering has moved it."""
    s = shell["cloth"]
    V = c.V[shell["ids"]]
    colors = None
    if (s.attrs["plain"] == 2).any():
        colors = np.ones((len(V), 4))
        colors[s.attrs["plain"] == 2, 3] = 0.0
    if meta["slot"] == "outer":
        side = fronts(suit, s)
        order = np.argsort(np.where(side > 0, 0, np.where(side < 0, 1, 2)), kind="stable")
        meta["fronts"] = [int((side > 0).sum()), int((side < 0).sum())]
    else:
        order = np.arange(len(V))
    back = np.empty_like(order)
    back[order] = np.arange(len(order))
    if suit.ctx.textures:
        k = Sheet(suit, s, shell["solid"], shell["size"])
        shell["paint"](k)
        size = k.finish(os.path.join(suit.ctx.textures, f"cloth_{name}.jpg"), hollows(suit, s))
        print(f"  cloth_{name:<18} {size / 1e3:>7.0f} kB  {k.metre * 1e3:.2f} mm per pixel")
    return {
        "positions": V[order], "tris": back[s.T], "colors": None if colors is None else colors[order],
        "uvs": np.stack([s.attrs["u"], s.attrs["v"]], axis=1)[order],
        "anchors": np.stack([s.attrs[k] for k in ON], axis=1)[order], "weld": shell["ids"][order],
    }


def base_top(suit, hem: float) -> Cloth:
    """The base layer's top. Cut from the tights, which are smooth over the
    chest on every body, but laid on the skin over the shoulders, where the
    tights float: bound to the skin there, no shape can come through it."""
    c = clip(suit.tights.copy(), suit.tights.V[:, 1] - hem)
    c = clip(c, 0.55 - c.attrs["arm"])
    c = cut_sleeves(suit, c)
    c = clip(c, np.linalg.norm(c.V - (suit.ctx.joint("neck_01") + np.array([0.0, 0.035, 0.030])), axis=1) - 0.118)
    c = subdivide(biggest(c))
    smooth(c, iterations=4, lam=0.5)
    front = bust(suit, c.V)
    _, _, q = suit.body.closest(c.V, k=12)
    off = c.V - q
    far = np.linalg.norm(off, axis=1)
    lie = ramp(c.V[:, 1], suit.y_chest + 0.01, suit.y_chest + 0.08)
    c.V = c.V - off / np.maximum(far, 1e-9)[:, None] * (np.maximum(far - 0.0045, 0) * lie)[:, None]
    smooth(c, iterations=4, lam=0.45)
    # clear of the skin, by a swelling so broad that nothing under it is drawn
    n = c.normals()
    t, _, q = suit.body.closest(c.V, k=10)
    d = np.einsum("ij,ij->i", c.V - q, geom.unit(geom.face_normals(suit.body.P, suit.body.tris[t])))
    lift = np.maximum(0.0045 - d, 0.0)
    e = np.concatenate([c.T[:, [0, 1]], c.T[:, [1, 2]], c.T[:, [2, 0]]])
    for _ in range(8):
        acc, deg = lift.copy(), np.ones(len(lift))
        for a, b in ((0, 1), (1, 0)):
            np.add.at(acc, e[:, a], lift[e[:, b]])
            np.add.at(deg, e[:, a], 1)
        lift = np.maximum(lift * (1 - front), acc / deg)
    c.V = c.V + n * lift[:, None]
    push_out(c, suit.body, 0.004 * (1 - front) - 0.05 * front)
    # below the straps first: the app evens that part out again on the shaped
    # body, over the step between the surfaces it is bound to as well
    chest = ((c.V[:, 1] < suit.y_chest + 0.14)
             & (c.V[:, 1] > float(c.V[:, 1].min()) + 0.02))
    order = np.argsort(~chest, kind="stable")
    back = np.empty_like(order)
    back[order] = np.arange(len(order))
    out = Cloth(c.V[order], back[c.T])
    out.chest = int(chest.sum())
    return out


def bust(suit, P: np.ndarray) -> np.ndarray:
    """1 on the front of the chest, 0 by the shoulders, sides and back."""
    return (ramp(P[:, 2], suit.torso_z + 0.01, suit.torso_z + 0.05) * (1 - ramp(np.abs(P[:, 0]), 0.14, 0.18))
            * (1 - ramp(P[:, 1], suit.y_chest + 0.03, suit.y_chest + 0.09)))
