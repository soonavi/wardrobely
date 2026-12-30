"""The head in polar coordinates: how far the scalp is in every direction, and
where the hair starts. Hats sit on it and textures.py paints stubble by it.
`tube` sweeps a round section along a path (glasses, earrings)."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter

from . import geom

DEG = np.pi / 180.0


def _dir(theta, phi):
    """Unit direction for azimuth theta (0 = front, +90deg = character's left)
    and elevation phi."""
    return np.stack([np.cos(phi) * np.sin(theta), np.sin(phi), np.cos(phi) * np.cos(theta)], axis=-1)


def _smooth(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


class Head:
    """Polar model of the neutral head: scalp radius in every direction."""

    N_TH, N_PH = 180, 91

    def __init__(self, ctx):
        self.ctx = ctx
        mesh = ctx.surface("head")
        hv = np.unique(mesh.tris)
        H = mesh.P[hv]
        self.top = float(H[:, 1].max())
        self.C = np.array([0.0, self.top - 0.105, 0.5 * (H[:, 2].min() + H[:, 2].max()) - 0.005])
        th = np.arange(self.N_TH) * 2 * np.pi / self.N_TH
        ph = np.linspace(-90, 90, self.N_PH) * DEG
        TH, PH = np.meshgrid(th, ph, indexing="ij")
        first, last = geom.radial_table(mesh, self.C, _dir(TH, PH).reshape(-1, 3))
        self.first = self._clean(first.reshape(self.N_TH, self.N_PH))
        # "Over the ears": the silhouette including the ear, but capped and
        # blurred into a soft bulge - the raw ear outline makes horns.
        raw_last = np.where(np.isnan(last), first, last).reshape(self.N_TH, self.N_PH)
        raw_first = np.where(np.isnan(first), 0.075, first).reshape(self.N_TH, self.N_PH)
        cover = np.maximum(raw_first, np.minimum(np.where(np.isnan(raw_last), raw_first, raw_last), raw_first + 0.02))
        self.last = np.maximum(gaussian_filter(cover, sigma=(4.0, 3.0), mode=("wrap", "nearest")), self.first)
        self.jaw_y = self.top - 0.215
        # Where hair leaves the head it must clear the neck, shoulders and back.
        self.body = geom.TriMesh(ctx.P0, np.concatenate([ctx.group_tris("helper-tights"), ctx.head_tris()]))
        self.axis_z = float(ctx.joint("neck_01")[2])

    @staticmethod
    def _clean(tbl):
        """Fill misses (rays out through the open neck) and take the facets off."""
        bad = np.isnan(tbl)
        tbl = np.where(bad, 0.075, tbl)
        return gaussian_filter(tbl, sigma=(1.6, 1.2), mode=("wrap", "nearest"))

    def radius(self, theta, phi, last=False):
        tbl = self.last if last else self.first
        t = (np.asarray(theta) % (2 * np.pi)) / (2 * np.pi) * self.N_TH
        p = (np.clip(np.asarray(phi), -90 * DEG, 90 * DEG) / DEG + 90) / 180 * (self.N_PH - 1)
        t0 = np.floor(t).astype(int)
        p0 = np.clip(np.floor(p).astype(int), 0, self.N_PH - 2)
        ft, fp = t - t0, p - p0
        t0, t1 = t0 % self.N_TH, (t0 + 1) % self.N_TH
        return ((1 - ft) * (1 - fp) * tbl[t0, p0] + ft * (1 - fp) * tbl[t1, p0]
                + (1 - ft) * fp * tbl[t0, p0 + 1] + ft * fp * tbl[t1, p0 + 1])

    def point(self, theta, phi, r):
        return self.C + np.asarray(r)[..., None] * _dir(np.asarray(theta), np.asarray(phi))

    def envelope(self, theta, y):
        """Horizontal distance from the neck/torso axis to the body surface at
        height y in direction theta (first wall met from inside)."""
        theta, y = np.atleast_1d(theta), np.atleast_1d(y)
        out = np.zeros(len(theta))
        for i, (t, yy) in enumerate(zip(theta, y)):
            d = np.array([[np.sin(t), 0.0, np.cos(t)]])
            f, _ = geom.radial_table(self.body, np.array([0.0, yy, self.axis_z]), d)
            out[i] = 0.05 if np.isnan(f[0]) else f[0]
        return out


# Hairline: elevation (deg) of the edge of the scalp as seen from the head
# centre, against |azimuth| (deg). Front is high on the forehead; it drops at
# the temple, dips into a sideburn in front of the ear, lifts over the ear and
# falls to the nape.
_HAIRLINE = PchipInterpolator(
    [0, 22, 40, 55, 68, 78, 92, 108, 128, 150, 180],
    [47, 46, 40, 27, 6, -4, 10, -4, -22, -31, -35],
)


def hairline(theta):
    a = np.abs(((np.asarray(theta) + np.pi) % (2 * np.pi)) - np.pi) / DEG
    return _HAIRLINE(a) * DEG


def _streaks(theta, seed, strength=0.16):
    """Soft light/dark bands running root to tip, so flat colour reads as strands."""
    rng = np.random.default_rng(seed)
    out = np.zeros_like(np.asarray(theta, dtype=float))
    for k, amp in ((9, 0.5), (17, 0.3), (31, 0.2), (53, 0.15)):
        out += amp * np.sin(k * theta + rng.uniform(0, 2 * np.pi))
    return 1.0 + strength * out


@dataclass
class Sheet:
    V: np.ndarray
    T: np.ndarray
    lum: np.ndarray


def _grid_tris(n_u, n_v, wrap_u, base=0, flip=False):
    tris = []
    for i in range(n_u if wrap_u else n_u - 1):
        i1 = (i + 1) % n_u
        for j in range(n_v - 1):
            a, b = base + i * n_v + j, base + i * n_v + j + 1
            c, d = base + i1 * n_v + j, base + i1 * n_v + j + 1
            tris += [(a, c, b), (b, c, d)] if flip else [(a, b, c), (b, d, c)]
    return np.asarray(tris, dtype=np.int64)


def tube(path, radii, n_seg=14, twist=0.0, seed=4, bump=0.0) -> Sheet:
    """A swept tube along `path` (K, 3) with per-point `radii` (K,)."""
    path = np.asarray(path, dtype=float)
    radii = np.broadcast_to(np.asarray(radii, dtype=float), (len(path),))
    tang = geom.unit(np.gradient(path, axis=0))
    ref = np.array([0.0, 0.0, 1.0])
    V, lum = [], []
    for i, (p, t, r) in enumerate(zip(path, tang, radii)):
        n1 = geom.unit(np.cross(t, ref) if abs(t @ ref) < 0.95 else np.cross(t, np.array([1.0, 0, 0])))
        n2 = np.cross(t, n1)
        a = np.arange(n_seg) * 2 * np.pi / n_seg + twist * i
        rr = r * (1.0 + bump * np.sin(3 * a + 1.9 * i))
        V.append(p + rr[:, None] * (np.cos(a)[:, None] * n1 + np.sin(a)[:, None] * n2))
        lum.append(_streaks(a * 0.5 + i * 0.35, seed, 0.2))
    V = np.concatenate(V)
    T = _grid_tris(len(path), n_seg, False).reshape(-1, 3)
    # rings run around the short axis here, so wrap the seam explicitly
    seam = []
    for i in range(len(path) - 1):
        a, b = i * n_seg + n_seg - 1, i * n_seg
        c, d = (i + 1) * n_seg + n_seg - 1, (i + 1) * n_seg
        seam += [(a, b, c), (b, d, c)]
    T = np.concatenate([T, np.asarray(seam, dtype=np.int64)])
    # close the tip
    tip = len(V)
    V = np.concatenate([V, path[-1:]])
    last = (len(path) - 1) * n_seg
    T = np.concatenate([T, np.asarray([(last + j, last + (j + 1) % n_seg, tip) for j in range(n_seg)])])
    return Sheet(V, T, np.concatenate(lum + [np.array([1.0])]))
