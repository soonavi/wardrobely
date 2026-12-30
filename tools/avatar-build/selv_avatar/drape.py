"""Offline cloth: let a cut garment hang on the body, once, at build time.

A small position-based solver (Müller et al. 2007). The garment is simulated in
the stance the app shows the figure in, because that is where its folds must be
right: arms down, cloth gathering under the arm and at the elbow. The result is
carried back to the rig's A-pose through each vertex's own skin weights, so the
app's skinning reproduces it exactly.

Nothing here runs on the phone.
"""
from __future__ import annotations

import numpy as np
from scipy.ndimage import label, map_coordinates
from scipy.spatial import cKDTree

from . import geom

# The lower half of STANCE_POSE in app/src/features/avatar3d/human/humanPose.ts,
# plus arms lifted clear. If that changes, folds stay plausible; rebuild to have them exact.
STANCE = {
    "clavicle_l": (0, 0, -0.06), "clavicle_r": (0, 0, 0.06),
    "upperarm_l": (0.04, 0, -0.5), "upperarm_r": (0.04, 0, 0.5),
    "thigh_l": (0, 0, -0.075), "thigh_r": (0, 0, 0.075),
    "foot_l": (0, 0, 0.075), "foot_r": (0, 0, -0.075),
}


def _euler(x, y, z) -> np.ndarray:
    """three.js XYZ order."""
    cx, sx, cy, sy, cz, sz = np.cos(x), np.sin(x), np.cos(y), np.sin(y), np.cos(z), np.sin(z)
    X = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Y = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Z = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return X @ Y @ Z


class Stance:
    """Skinning matrices of the stance, and points carried in and out of it."""

    def __init__(self, rig, J0: np.ndarray, pose=STANCE):
        n = len(rig.names)
        M = np.zeros((n, 4, 4))
        for i, name in enumerate(rig.names):
            p = rig.parents[i]
            L = np.eye(4)
            L[:3, :3] = _euler(*pose.get(name, (0, 0, 0)))
            L[:3, 3] = J0[i] - (J0[p] if p >= 0 else 0.0)
            M[i] = (M[p] if p >= 0 else np.eye(4)) @ L
        inv = np.tile(np.eye(4), (n, 1, 1))
        inv[:, :3, 3] = -J0
        self.S = M @ inv

    def matrices(self, joints: np.ndarray, weights: np.ndarray) -> np.ndarray:
        return np.einsum("nk,nkij->nij", weights, self.S[joints])

    @staticmethod
    def pose(A: np.ndarray, V: np.ndarray) -> np.ndarray:
        return np.einsum("nij,nj->ni", A[:, :3, :3], V) + A[:, :3, 3]

    @staticmethod
    def unpose(A: np.ndarray, V: np.ndarray) -> np.ndarray:
        return np.linalg.solve(A[:, :3, :3], (V - A[:, :3, 3])[:, :, None])[:, :, 0]


class Collider:
    """Signed distance to a closed surface on a grid, plus how much room other
    clothes worn under this one need at each point of it."""

    def __init__(self, P: np.ndarray, tris: np.ndarray, cell: float = 0.007, reach: float = 0.05):
        self.P, self.tris = P, tris
        self.mesh = geom.TriMesh(P, tris)
        N = geom.vertex_normals(P, tris)
        # Dense surface samples: a nearest-sample lookup is as good as exact
        # point-to-triangle distance at this grid size, and much faster.
        pts, nrm, src = [P[np.unique(tris)]], [N[np.unique(tris)]], [np.unique(tris)]
        for k in (4,):
            for i in range(k + 1):
                for j in range(k + 1 - i):
                    w = np.array([i, j, k - i - j]) / k
                    if w.max() == 1:
                        continue
                    pts.append(np.einsum("k,tkj->tj", w, P[tris]))
                    nrm.append(geom.unit(np.einsum("k,tkj->tj", w, N[tris])))
                    src.append(tris[:, int(np.argmax(w))])
        self.pts, self.nrm, self.src = np.concatenate(pts), np.concatenate(nrm), np.concatenate(src)
        self.tree = cKDTree(self.pts)
        self.cell = cell
        self.lo = P[np.unique(tris)].min(axis=0) - reach - cell
        hi = P[np.unique(tris)].max(axis=0) + reach + cell
        self.shape = np.ceil((hi - self.lo) / cell).astype(int) + 1
        axes = [self.lo[i] + cell * np.arange(self.shape[i]) for i in range(3)]
        G = np.stack(np.meshgrid(*axes, indexing="ij"), axis=-1).reshape(-1, 3)
        d, i = self.tree.query(G, distance_upper_bound=reach)
        sdf = np.full(len(G), reach)
        near = np.isfinite(d)
        off = G[near] - self.pts[i[near]]
        side = np.einsum("ij,ij->i", off, self.nrm[i[near]])
        sdf[near] = np.where(np.abs(side) > 0.3 * d[near], np.sign(side) * d[near], side)
        # Cells beyond reach are open air if they connect to the edge of the grid, deep flesh if not.
        far, count = label(~near.reshape(self.shape))
        air = far[0, 0, 0]
        self.sdf = sdf.reshape(self.shape)
        self.sdf[(far > 0) & (far != air)] = -reach
        del count
        self.grad = np.stack(np.gradient(self.sdf, cell), axis=0)

    def sample(self, X: np.ndarray):
        c = ((X - self.lo) / self.cell).T
        d = map_coordinates(self.sdf, c, order=1, mode="nearest")
        g = np.stack([map_coordinates(self.grad[k], c, order=1, mode="nearest") for k in range(3)], axis=1)
        return d, geom.unit(g)

    def nearest_vertex(self, X: np.ndarray) -> np.ndarray:
        """The body vertex under each point."""
        return self.src[self.tree.query(X)[1]]


def edges_of(T: np.ndarray) -> np.ndarray:
    return np.unique(np.sort(np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]), axis=1), axis=0)


def bend_pairs(T: np.ndarray) -> np.ndarray:
    """The two far corners of every pair of triangles that share an edge."""
    e = np.concatenate([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    far = np.concatenate([T[:, 2], T[:, 0], T[:, 1]])
    key = np.sort(e, axis=1)
    order = np.lexsort((key[:, 1], key[:, 0]))
    k, f = key[order], far[order]
    same = np.nonzero(np.all(k[1:] == k[:-1], axis=1))[0]
    return np.stack([f[same], f[same + 1]], axis=1)


def colour(E: np.ndarray, n: int) -> list[np.ndarray]:
    """Split constraints into groups that share no vertex, so each group can be
    solved at once."""
    used: list[set[int]] = []
    groups: list[list[int]] = []
    for i, (a, b) in enumerate(E.tolist()):
        for u, g in zip(used, groups):
            if a not in u and b not in u:
                u.add(a); u.add(b); g.append(i)
                break
        else:
            used.append({a, b}); groups.append([i])
    return [np.asarray(g) for g in groups]


def simulate(X: np.ndarray, T: np.ndarray, rest: np.ndarray, body: Collider, *, gap, steps: int = 1200,
             gravity: float = 5.0, bend: float = 0.05, friction: float = 0.35, inv_mass: np.ndarray | None = None,
             edge_scale: np.ndarray | None = None, ties: list | None = None, sides: np.ndarray | None = None,
             stretch: float = 1.0, damping: float = 0.995, compress: float = 1.0,
             tether: tuple | None = None) -> np.ndarray:
    """Hang the cloth. `X` posed start, `rest` the shape it was cut to (edge
    lengths come from there), `gap` how far off the body it must stay,
    `inv_mass` 0 pins a vertex, `sides` +1/-1 keeps a vertex on that side of
    the middle (trouser legs), `ties` extra (a, b, length) distance constraints,
    `tether` (vertex it hangs from, most it may be away) per vertex: one pass
    per step leaves long cloth springy, and woven cloth does not stretch."""
    X = X.copy()
    n = len(X)
    E = edges_of(T)
    L = np.linalg.norm(rest[E[:, 0]] - rest[E[:, 1]], axis=1)
    if edge_scale is not None:
        L = L * edge_scale(E) if callable(edge_scale) else L * edge_scale
    B = bend_pairs(T)
    LB = np.linalg.norm(rest[B[:, 0]] - rest[B[:, 1]], axis=1)
    w = np.ones(n) if inv_mass is None else np.asarray(inv_mass, dtype=np.float64)

    def pack(E, L, stiff):
        out = []
        for g in colour(E, n):
            a, b = E[g, 0], E[g, 1]
            s = w[a] + w[b]
            ok = s > 0
            a, b, l, s = a[ok], b[ok], L[g][ok], s[ok]
            if len(a):
                out.append((a, b, l, (w[a] / s * stiff)[:, None], (w[b] / s * stiff)[:, None]))
        return out

    stretchers = pack(E, L, stretch)
    benders = pack(B, LB, bend)
    if ties:
        te = np.asarray([(a, b) for a, b, _ in ties]); tl = np.asarray([l for *_, l in ties])
        stretchers += pack(te, tl, 1.0)
    gap = np.broadcast_to(np.asarray(gap, dtype=np.float64), (n,))
    # Many short steps with one pass each converge far faster than few long ones.
    dt = 1 / 450
    vel = np.zeros_like(X)
    fall = np.array([0.0, -gravity * dt, 0.0])
    free = w > 0
    for step in range(steps):
        ramp = min(1.0, (step + 1) / (0.25 * steps))
        vel[free] = vel[free] * damping + fall * ramp
        prev = X.copy()
        X[free] += vel[free] * dt
        for it in range(1):
            for a, b, l, wa, wb in stretchers:
                d = X[b] - X[a]
                m = np.sqrt(np.einsum("ij,ij->i", d, d)) + 1e-12
                c = 1 - l / m
                if compress != 1.0:
                    c = np.where(c < 0, c * compress, c)
                d *= c[:, None]
                X[a] += d * wa
                X[b] -= d * wb
            if it == 0:
                for a, b, l, wa, wb in benders:
                    d = X[b] - X[a]
                    m = np.sqrt(np.einsum("ij,ij->i", d, d)) + 1e-12
                    d *= np.minimum(1 - l / m, 0.0)[:, None]      # resists folding, not opening out
                    X[a] += d * wa
                    X[b] -= d * wb
        if tether is not None:
            root, reach = tether
            d = X - X[root]
            m = np.sqrt(np.einsum("ij,ij->i", d, d)) + 1e-12
            X -= d * np.where(free, np.maximum(1 - reach / m, 0), 0.0)[:, None]
        d, g = body.sample(X)
        hit = (d < gap) & free
        if hit.any():
            X[hit] += g[hit] * (gap[hit] - d[hit])[:, None]
            move = X[hit] - prev[hit]
            tangent = move - np.einsum("ij,ij->i", move, g[hit])[:, None] * g[hit]
            X[hit] -= friction * tangent
        if sides is not None:
            for s in (1, -1):
                m = (sides == s) & (X[:, 0] * s < 0.0015)
                X[m, 0] = 0.0015 * s
        vel = (X - prev) / dt
        speed = np.linalg.norm(vel, axis=1)
        fast = speed > 1.5
        vel[fast] *= (1.5 / speed[fast])[:, None]
    return X


def visibility(X: np.ndarray, N: np.ndarray, occluders: list[tuple[np.ndarray, np.ndarray]], *, rays: int = 72,
               cell: float = 0.006, bias: float = 0.010) -> np.ndarray:
    """How much of the sky in front of each point is open, 0..1, cosine
    weighted: soft shadow in folds, under collars and between the legs."""
    soup = []
    for P, tris in occluders:
        for i in range(4):
            for j in range(4 - i):
                w = np.array([i, j, 3 - i - j]) / 3
                soup.append(np.einsum("k,tkj->tj", w, P[tris]))
    S = np.concatenate(soup)
    k = np.arange(rays) + 0.5
    phi, z = k * np.pi * (3 - 5 ** 0.5), 1 - 2 * k / rays
    D = np.stack([np.sqrt(1 - z * z) * np.cos(phi), z, np.sqrt(1 - z * z) * np.sin(phi)], axis=1)
    got, total = np.zeros(len(X)), np.zeros(len(X))
    for d in D:
        c = N @ d
        face = c > 0.05
        u = geom.unit(np.cross(d, [0.0, 0.0, 1.0] if abs(d[2]) < 0.9 else [1.0, 0.0, 0.0]))
        v = np.cross(d, u)
        lo = np.array([(S @ u).min(), (S @ v).min()])
        si = ((S @ u - lo[0]) / cell).astype(int), ((S @ v - lo[1]) / cell).astype(int)
        depth = np.full((si[0].max() + 2, si[1].max() + 2), -np.inf)
        np.maximum.at(depth, si, S @ d)
        xi = np.clip(((X @ u - lo[0]) / cell).astype(int), 0, depth.shape[0] - 1)
        yi = np.clip(((X @ v - lo[1]) / cell).astype(int), 0, depth.shape[1] - 1)
        open_ = np.clip(1 - (depth[xi, yi] - X @ d - bias) / 0.008, 0, 1)
        sky = 0.6 + 0.4 * max(d[1], -0.5)          # rooms are lit from above
        got[face] += (c * open_ * sky)[face]
        total[face] += (c * sky)[face]
    return got / np.maximum(total, 1e-9)
