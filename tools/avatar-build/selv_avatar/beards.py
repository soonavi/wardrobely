"""Facial hair: short hairs painted on a thin layer over the skin, and for
everything longer than stubble, loose locks standing on it.

Both take their picture from app/assets/avatar/beard.jpg, which
`beard_texture.py` draws on this same head: the upper half is the beard area
unrolled (`Unroll`), every hair lying the way `growth` says; the lower half is
a row of locks.

Vertex colour is data for the app's beard shader (`human/humanBeard.ts`):
r how much the skin is darkened under the hair, g a tone per lock, b depth in
the beard (0 at the skin, 1 at the tips), a how many of the hairs grow here.
"""
from __future__ import annotations

from typing import NamedTuple

import numpy as np
from scipy.spatial import cKDTree

from . import geom
from .cloth import Cloth, clip
from .extras import Face
from .parts import Material, Part

LOCKS = 8    # different locks across the lower half of the picture


def _ss(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


class Style(NamedTuple):
    under: float         # darkening of the skin
    depth: float         # b for the painted layer
    cards: int = 0
    length: float = 0.0  # metres, on the chin
    lift: float = 0.0    # how far off the skin the locks stand, over their length
    width: float = 0.0
    edge: float = 0.009  # over how far the hairs thin out at the border


STYLES = {
    "stubble": Style(0.24, 0.55, edge=0.026),
    "mustache": Style(0.62, 0.35, 440, 0.0115, 0.30, 0.0030, 0.004),
    "goatee": Style(0.72, 0.30, 690, 0.0170, 0.36, 0.0036, 0.008),
    "full": Style(0.78, 0.30, 1700, 0.0200, 0.30, 0.0040, 0.014),
}


def _ripple(p, size: float, seed: int):
    """Smooth noise over space, about -1..1, `size` metres from hill to hill."""
    rng = np.random.default_rng(seed)
    k = geom.unit(rng.standard_normal((9, 3))) * rng.uniform(0.7, 1.4, (9, 1)) * np.pi / size
    return np.sin(p @ k.T + rng.uniform(0, 2 * np.pi, 9)).sum(axis=1) / 3.0


def _above_lip(face: Face, x, y, reach: float):
    """> 0 on the moustache: full under the nose, falling to a point past the corners of the mouth."""
    k = np.clip(x / reach, 0.0, 1.0)
    top = face.nose_base - 0.0015 - (face.nose_base - face.mouth[1] - 0.0045) * k ** 3.0
    bottom = face.lip_top - 0.004 - (face.lip_top - face.mouth[1] + 0.004) * k ** 1.5
    return np.minimum.reduce([top - y, y - bottom, reach - x])


def area(face: Face, style: str) -> Cloth:
    """The skin a style grows on, with `density` (0..1) per vertex."""
    c = face.cloth.copy()
    V = c.V
    x, y, z = np.abs(V[:, 0]), V[:, 1], V[:, 2]
    m, half = face.mouth, face.mouth_half
    not_lips = 0.5 - c.attrs["lips"]
    lip = _above_lip(face, x, y, half + (0.014 if style in ("full", "stubble") else 0.008))
    if style == "mustache":
        f = lip
    elif style == "goatee":
        # Round the corners of the mouth and in towards the chin.
        down = np.clip((face.lip_bottom - y) / (face.lip_bottom - face.chin_y + 0.004), 0.0, 1.0)
        reach = half + 0.010 - (half - 0.012) * down ** 1.7
        f = np.minimum.reduce([reach - x, m[1] + 0.006 - y, y - (face.chin_y - 0.016), z - (m[2] - 0.05)])
        f = np.maximum(f, lip)
    else:  # full / stubble
        cheek = face.lip_top + 0.004 + 0.060 * np.clip((x - half) / 0.055, 0.0, 1.0) ** 1.25
        # The neckline climbs from under the chin to the angle of the jaw.
        back = np.clip((m[2] - 0.012 - z) / (m[2] - 0.012 - face.ear_z), 0.0, 1.0)
        neck = face.chin_y - 0.024 + (m[1] - face.chin_y + 0.008) * back ** 1.8
        f = np.minimum.reduce([cheek - y, y - neck, z - (face.ear_z + 0.001)])
        f = np.maximum(f, lip)
    # Nobody's outline is ruled.
    f = f + 0.0016 * _ripple(V, 0.012, 3) * _ss((x - half) / 0.01)
    f = np.minimum(f, not_lips * 0.05)
    c = clip(c, f)
    rim = c.boundary_verts()
    # Hair stops dead at the lip and thins out everywhere else.
    at_lip = c.attrs["lips"][rim] > 0.2
    width = STYLES[style].edge
    # ... over less distance on the moustache, which is only a centimetre high.
    width = width + (min(width, 0.0035) - width) * _ss((c.V[:, 1] - face.mouth[1] - 0.002) / 0.004) * _ss((half + 0.014 - np.abs(c.V[:, 0])) / 0.008)
    d = cKDTree(c.V[rim[~at_lip]]).query(c.V)[0] / width
    if at_lip.any():
        d = np.minimum(d, 0.45 + cKDTree(c.V[rim[at_lip]]).query(c.V)[0] / 0.003)
    patchy = 1.0 - 0.22 * _ss(_ripple(c.V, 0.014, 8)) * (style == "stubble")
    c.attrs["density"] = _ss(d) * patchy
    return c


def growth(face: Face, p: np.ndarray, n: np.ndarray) -> np.ndarray:
    """Unit direction the hair lies in, along the skin."""
    d = np.tile(np.array([0.0, -1.0, 0.22]), (len(p), 1))
    side = np.tanh(p[:, 0] / 0.004)
    lip = _ss((p[:, 1] - face.lip_top + 0.004) / 0.006) * _ss((face.mouth_half + 0.012 - np.abs(p[:, 0])) / 0.012)
    d[:, 0] += side * (1.25 * lip + 0.12)
    # Cheeks sweep back a little, towards the jaw.
    d[:, 2] -= 0.55 * _ss((np.abs(p[:, 0]) - 0.035) / 0.03)
    d -= n * np.einsum("ij,ij->i", d, n)[:, None]
    return geom.unit(d)


class Unroll:
    """The beard area on a plane: direction from a point inside the jaw, with
    equal angles as equal distances. (u, v) in 0..1 x 0..0.5, v down the face."""

    def __init__(self, face: Face):
        self.o = np.array([0.0, face.mouth[1] - 0.004, face.ear_z + 0.018])
        axis = geom.unit(np.array([0.0, -0.45, 1.0]))
        self.frame = np.stack([[1.0, 0.0, 0.0], np.cross([1.0, 0.0, 0.0], axis), axis])
        flat = self._flat(area(face, "stubble").V)
        self.lo, self.hi = flat.min(axis=0) - 0.04, flat.max(axis=0) + 0.04

    def _flat(self, p):
        d = geom.unit(p - self.o) @ self.frame.T
        angle = np.arccos(np.clip(d[:, 2], -1, 1))
        return geom.unit(d[:, :2]) * angle[:, None]

    def __call__(self, p):
        q = (self._flat(np.atleast_2d(p)) - self.lo) / (self.hi - self.lo)
        return np.stack([q[:, 0], 0.5 * q[:, 1]], axis=1)


def scatter(c: Cloth, n: int, rng, weight: np.ndarray | None = None):
    """`n` points on a cloth, even by area times `weight`: (points, normals, triangle, barycentric)."""
    fn = geom.face_normals(c.V, c.T)
    a = np.linalg.norm(fn, axis=1)
    if weight is not None:
        a = a * weight[c.T].mean(axis=1)
    order = (np.arange(n) + rng.random(n)) / n     # stratified, so no bald spots
    t = np.searchsorted(np.cumsum(a) / a.sum(), order).clip(0, len(c.T) - 1)
    r1, r2 = np.sqrt(rng.random(n)), rng.random(n)
    w = np.stack([1 - r1, r1 * (1 - r2), r1 * r2], axis=1)
    N = c.normals()
    return (np.einsum("nk,nkj->nj", w, c.V[c.T[t]]), geom.unit(np.einsum("nk,nkj->nj", w, N[c.T[t]])), t, w)


def _cards(face: Face, c: Cloth, s: Style, seed: int):
    rng = np.random.default_rng(seed)
    p, n, t, w = scatter(c, s.cards, rng, 0.25 + 0.75 * c.attrs["density"])
    dens = np.einsum("nk,nk->n", w, c.attrs["density"][c.T[t]])
    d = growth(face, p, n)
    # Neighbours lean together; no two quite agree.
    drift = np.stack([_ripple(p, 0.016, 20 + a) for a in range(3)], axis=1)
    d = geom.unit(d + 0.28 * drift + 0.13 * rng.standard_normal(p.shape))
    d = geom.unit(d - n * np.einsum("ij,ij->i", d, n)[:, None])
    # Longest on the chin, short up the cheeks and wherever the beard is thinning out.
    chin = _ss((face.lip_bottom + 0.004 - p[:, 1]) / 0.03) * _ss((0.052 - np.abs(p[:, 0])) / 0.03)
    length = s.length * (0.42 + 0.58 * chin) * (0.35 + 0.65 * dens) * rng.uniform(0.6, 1.25, len(p))
    above = (p[:, 1] > face.lip_top - 0.004) & (np.abs(p[:, 0]) < face.mouth_half + 0.012)
    # A moustache is combed aside and trimmed at the lip.
    drop = np.maximum(p[:, 1] - face.lip_top + 0.0035, 0.002) / np.maximum(-d[:, 1], 0.12)
    length = np.where(above, np.minimum(length, np.clip(drop, 0.004, s.length)), length)
    across = geom.unit(np.cross(d, n))
    roll = rng.uniform(-0.75, 0.75, len(p))[:, None]
    across = across * np.cos(roll) + n * np.sin(roll)
    lift = s.lift * rng.uniform(0.55, 1.25, len(p))
    bend = rng.uniform(-0.18, 0.18, len(p))
    half = 0.5 * s.width * rng.uniform(0.75, 1.15, len(p)) * (0.6 + 0.4 * dens)
    tile = rng.integers(0, LOCKS, len(p))
    tone = np.clip(rng.normal(0.5, 0.24, len(p)) + 0.10 * _ripple(p, 0.010, 31), 0, 1)
    V, U, C, A = [], [], [], []
    for k in (0.0, 0.5, 1.0):
        mid = p + length[:, None] * (d * (k * (1 - 0.3 * lift))[:, None] + n * (lift * (1 - (1 - k) ** 2))[:, None]
                                     + across * (bend * k * k)[:, None] + np.array([0.0, -0.30, 0.0]) * k * k)
        mid = mid - n * 0.0004 * (1 - k)
        for e in (-1.0, 1.0):
            V.append(mid + across * (e * half * (1 - 0.45 * k * k))[:, None])
            U.append(np.stack([(tile + 0.5 + 0.46 * e) / LOCKS, np.full(len(p), 0.512 + 0.476 * k)], axis=1))
            C.append(np.stack([np.zeros(len(p)), tone, np.full(len(p), 0.15 + 0.85 * k), dens], axis=1))
            A.append(p)
    V, U, C, A = (np.stack(q, axis=1) for q in (V, U, C, A))
    # Lowest first: hair from above lies over hair below, and nothing here writes depth.
    order = np.argsort(p[:, 1] + 0.004 * rng.standard_normal(len(p)))
    m = len(p)
    quad = np.array([[0, 2, 1], [1, 2, 3], [2, 4, 3], [3, 4, 5]])
    T = (quad[None] + 6 * np.arange(m)[:, None, None]).reshape(-1, 3)
    V, U, C, A = (q[order].reshape(m * 6, -1) for q in (V, U, C, A))
    a, b, e = V[T[0::4, 0]], V[T[0::4, 1]], V[T[0::4, 2]]
    if np.einsum("ij,ij->i", np.cross(b - a, e - a), n[order]).mean() < 0:
        T = T[:, ::-1]
    # Light each lock as the patch of skin it stands on: neighbours share a normal.
    _, patch = cKDTree(c.V).query(p[order])
    return V, T, U, C, A, np.repeat(patch, 6)


def beard_parts(ctx) -> list[Part]:
    face = Face(ctx)
    unroll = Unroll(face)
    out = []
    for i, (style, s) in enumerate(STYLES.items()):
        c = area(face, style)
        n = len(c.V)
        V = [c.V + c.normals() * 0.00035]
        T, U = [c.T], [unroll(c.V)]
        C = [np.stack([np.full(n, s.under), np.full(n, 0.5), np.full(n, s.depth), c.attrs["density"]], axis=1)]
        A, W = [c.V], [np.arange(n)]
        if s.cards:
            v, t, u, col, a, weld = _cards(face, c, s, 40 + i)
            V.append(v), T.append(t + n), U.append(u), C.append(col), A.append(a), W.append(weld)
        out.append(Part(
            name=f"Beard_{style}", positions=np.concatenate(V), tris=np.concatenate(T), colors=np.concatenate(C),
            uvs=np.concatenate(U), anchors=np.concatenate(A), weld=np.concatenate(W),
            material=Material("Beard", color=(0.16, 0.11, 0.08, 1), roughness=0.62, double_sided=True, alpha_blend=True, role="beard"),
            kind="beard", bind_surface="head", visible=False, meta={"id": style, "texture": "beard"},
        ))
    return out
