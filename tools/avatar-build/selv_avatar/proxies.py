"""Hair, brows and lashes from MakeHuman's CC0 system assets.

A MakeHuman proxy is an `.obj` (topology and UVs) plus an `.mhclo` that says
where each of its vertices sits: three base-mesh vertices, their weights, and
an offset scaled by a few head measurements. Fitting one to our neutral body is
that sum. After that it is a surface-bound part like any other.
"""
from __future__ import annotations

import os

import numpy as np
from scipy.spatial import cKDTree

from . import geom
from .parts import Material, Part


def cc0_folder(system: str, *path: str) -> str:
    """A folder of the system assets, refused unless its own files say CC0.

    The same files also circulate under MakeHuman's AGPL (Linux distributions
    package them that way), so where a copy came from matters.
    """
    folder = os.path.join(system, *path)
    notes = [f for f in sorted(os.listdir(folder)) if f.endswith((".mhclo", ".mhmat"))]
    if not any("explicitly released as CC0" in open(os.path.join(folder, f), errors="replace").read() for f in notes):
        raise RuntimeError(f"{folder} carries no CC0 release note. Use makehuman_system_assets_cc0.zip; see README.md.")
    return folder


class Proxy:
    def __init__(self, ctx, folder: str):
        name = os.path.basename(folder)
        verts, scales, reading = [], {}, False
        for line in open(os.path.join(folder, name + ".mhclo")):
            w = line.split()
            if not w or line.startswith("#"):
                continue
            if w[0] in ("x_scale", "y_scale", "z_scale"):
                a, b, den = int(w[1]), int(w[2]), float(w[3])
                axis = "xyz".index(w[0][0])
                # den is in decimetres; so is the offset it scales
                scales[axis] = abs(ctx.P0[a, axis] - ctx.P0[b, axis]) / den
            elif w[0] == "verts":
                reading = True
            elif reading and w[0].lstrip("-").isdigit() and len(w) in (1, 9):
                verts.append([float(x) for x in w] if len(w) == 9 else [float(w[0])] * 3 + [1, 0, 0, 0, 0, 0])
            elif reading and w[0] in ("weights", "delete_verts"):
                break
        A = np.asarray(verts)
        ids = A[:, :3].astype(int)
        self.on = (ctx.P0[ids] * A[:, 3:6, None]).sum(axis=1)  # where on the body each vertex hangs from
        self.V = self.on + A[:, 6:9] * [scales[0], scales[1], scales[2]]

        uvs, fv, ft = [], [], []
        for line in open(os.path.join(folder, name + ".obj")):
            if line.startswith("vt "):
                uvs.append([float(x) for x in line.split()[1:3]])
            elif line.startswith("f "):
                c = [p.split("/") for p in line.split()[1:]]
                if len(c) == 3:
                    c.append(c[0])
                fv.append([int(p[0]) - 1 for p in c])
                ft.append([int(p[1]) - 1 for p in c])
        uv = np.asarray(uvs)
        self.quads = np.asarray(fv)
        self.quad_uvs = np.stack([uv[ft][..., 0], 1.0 - uv[ft][..., 1]], axis=2)  # glTF: v runs down

    def split(self) -> "Proxy":
        """Render vertices: one per position and UV."""
        key = np.concatenate([self.quads.reshape(-1, 1), np.round(self.quad_uvs.reshape(-1, 2) * 1e6)], axis=1).astype(np.int64)
        uniq, inv = np.unique(key, axis=0, return_inverse=True)
        q = inv.reshape(-1, 4)
        t = np.concatenate([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
        w = uniq[:, 0][t]
        self.tris = t[(w[:, 0] != w[:, 1]) & (w[:, 1] != w[:, 2]) & (w[:, 0] != w[:, 2])]
        self.weld = uniq[:, 0]
        self.uv = uniq[:, 1:] / 1e6
        return self

    @property
    def P(self) -> np.ndarray:
        return self.V[self.weld]


def _smooth(x):
    x = np.clip(x, 0.0, 1.0)
    return x * x * (3 - 2 * x)


def rounder(p: Proxy) -> None:
    """One Catmull-Clark step: the coarser proxies show their corners up close."""
    q, V, n = p.quads, p.V, len(p.V)
    e = np.sort(np.stack([q, np.roll(q, -1, axis=1)], axis=2).reshape(-1, 2), axis=1)
    edges, inv, count = np.unique(e, axis=0, return_inverse=True, return_counts=True)
    inv = inv.reshape(-1, 4)
    face = V[q].mean(axis=1)
    mid = V[edges].mean(axis=1)
    inner = count == 2
    fsum = np.zeros_like(mid)
    for k in range(4):
        np.add.at(fsum, inv[:, k], face)
    ept = np.where(inner[:, None], (mid * 2 + fsum) / 4, mid)
    val, favg, eavg = np.zeros(n), np.zeros((n, 3)), np.zeros((n, 3))
    for k in range(4):
        np.add.at(val, q[:, k], 1)
        np.add.at(favg, q[:, k], face)
    edeg, bdeg, bsum = np.zeros(n), np.zeros(n), np.zeros((n, 3))
    for k in (0, 1):
        np.add.at(edeg, edges[:, k], 1)
        np.add.at(eavg, edges[:, k], mid)
        np.add.at(bdeg, edges[~inner, k], 1)
        np.add.at(bsum, edges[~inner, k], mid[~inner])
    m = np.maximum(val, 1)[:, None]
    smooth = (favg / m + 2 * eavg / np.maximum(edeg, 1)[:, None] + (m - 3) * V) / m
    rim = (bsum + 2 * V) / 4
    corner = (val == 1) | (bdeg > 2)
    vpt = np.where((bdeg == 2)[:, None] & ~corner[:, None], rim, np.where((bdeg > 0)[:, None] | (val < 3)[:, None], V, smooth))
    E, F = n, n + len(edges)
    fi = F + np.arange(len(q))
    out_v, out_uv = [], []
    uvq = p.quad_uvs
    uvc = uvq.mean(axis=1)
    uve = (uvq + np.roll(uvq, -1, axis=1)) / 2
    for k in range(4):
        j = (k - 1) % 4
        out_v.append(np.stack([q[:, k], E + inv[:, k], fi, E + inv[:, j]], axis=1))
        out_uv.append(np.stack([uvq[:, k], uve[:, k], uvc, uve[:, j]], axis=1))
    p.V, p.quads, p.quad_uvs = np.concatenate([vpt, ept, face]), np.concatenate(out_v), np.concatenate(out_uv)


def knot(p: Proxy, ctx) -> None:
    """Swap a ponytail's tail for a coil of the same hair."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components

    q, n = p.quads, len(p.V)
    e = np.concatenate([q[:, [k, (k + 1) % 4]] for k in range(4)])
    _, label = connected_components(coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(n, n)), directed=False)
    neck = ctx.joint("neck_01")[1]
    low = np.full(label.max() + 1, np.inf)
    np.minimum.at(low, label, p.V[:, 1])
    tail = low[label] < neck
    root = p.V[tail]
    root = root[root[:, 1] > np.quantile(root[:, 1], 0.96)].mean(axis=0)
    keep = ~tail[q[:, 0]]
    centre = root + np.array([0.0, 0.0, -0.022])
    # a rope wound twice around itself, seen end-on from behind
    turns, K, R = 2.3, 78, 12
    k = np.linspace(0, 1, K)
    a = 2 * np.pi * turns * k
    big = 0.030 * (1 - 0.80 * k)
    path = centre + np.stack([big * np.cos(a), big * np.sin(a), -0.020 * _smooth(k * 1.2)], axis=1)
    thick = 0.0165 * (1 - 0.25 * k) * _smooth(k / 0.06 + 0.3) * _smooth((1 - k) / 0.04 + 0.2)
    t = geom.unit(np.gradient(path, axis=0))
    side = geom.unit(np.cross(t, [0, 0, 1.0]))
    up = np.cross(side, t)
    b = np.arange(R) * 2 * np.pi / R
    ring = path[:, None] + thick[:, None, None] * (np.cos(b)[None, :, None] * side[:, None] + np.sin(b)[None, :, None] * up[:, None])
    i, j = np.meshgrid(np.arange(K - 1), np.arange(R), indexing="ij")
    i, j = i.ravel(), j.ravel()
    ids = lambda i, j: n + i * R + j % R
    quads = np.stack([ids(i, j), ids(i, j + 1), ids(i + 1, j + 1), ids(i + 1, j)], axis=1)
    # strands run along the rope: a clean patch of the scalp hair, folded back and forth
    fold = lambda x: np.abs((x + 1) % 2 - 1)
    uv = lambda i, j: np.stack([0.17 + 0.10 * fold(2 * j / R), 0.25 + 0.16 * fold(i / 16)], axis=1)
    p.V = np.concatenate([p.V, ring.reshape(-1, 3)])
    p.quads = np.concatenate([q[keep], quads])
    p.quad_uvs = np.concatenate([p.quad_uvs[keep], np.stack([uv(i, j), uv(i, j + 1), uv(i + 1, j + 1), uv(i + 1, j)], axis=1)])


# clumps of drawn coils in the afro's image: top left corners, and their size
COILS = ((0.16, 0.50), (0.32, 0.50), (0.48, 0.50))
COIL_SIZE = 0.15


def afro(p: Proxy, ctx) -> None:
    """A round afro: the source's outer shell blown up into a ball from the
    hairline out, and covered in short curls. The source stands its curls on
    end in rows, which show as bands across the front."""
    # the source is two whole shells and a few hundred loose cards
    q, uv = p.quads, p.quad_uvs
    shell = (uv[:, :, 0].max(axis=1) < 0.655) & (uv[:, :, 1].max(axis=1) < 0.465)
    shell &= uv[:, :, 1].min(axis=1) > 0.06
    p.quads, p.quad_uvs = q[shell], uv[shell]
    rounder(p)
    q, V = p.quads, p.V
    used = np.unique(q)
    e = np.sort(np.stack([q, np.roll(q, -1, axis=1)], axis=2).reshape(-1, 2), axis=1)
    edges, count = np.unique(e, axis=0, return_counts=True)
    hairline = cKDTree(V[np.unique(edges[count == 1])])
    brow = float(ctx.P0[ctx.mh.base.group_verts("helper-l-eye"), 1].mean()) + 0.02
    centre = np.array([0.0, brow + 0.045, float(V[used, 2].mean()) - 0.004])
    size = np.array([0.142, 0.138, 0.148])
    away = V[used] - centre
    ball = away / np.linalg.norm(away / size, axis=1, keepdims=True)
    t = _smooth(hairline.query(V[used])[0] / 0.055 + 0.12)[:, None]
    lump = 1 + 0.012 * np.sin(away @ [61, 23, 37]) * np.sin(away @ [-29, 53, 41])
    V[used] += (ball * lump[:, None] - away) * t
    for _ in range(4):
        acc, deg = np.zeros_like(V), np.zeros(len(V))
        for i, j in ((0, 1), (1, 0)):
            np.add.at(acc, edges[:, i], V[edges[:, j]])
            np.add.at(deg, edges[:, i], 1)
        inner = np.setdiff1d(used, np.unique(edges[count == 1]))
        V[inner] += 0.5 * (acc[inner] / deg[inner, None] - V[inner])
    # curls: small cards lying at random angles, so none lines up with its neighbour
    rng = np.random.default_rng(7)
    A, B, C, D = (V[q[:, k]] for k in range(4))
    n = np.cross(C - A, D - B)
    area = np.linalg.norm(n, axis=1)
    N = 2600
    f = rng.choice(len(q), N, p=area / area.sum())
    s, r = rng.random((2, N, 1))
    root = (A[f] * (1 - s) + B[f] * s) * (1 - r) + (D[f] * (1 - s) + C[f] * s) * r
    out = geom.unit(n[f])
    out *= np.sign(np.einsum("ij,ij->i", out, root - centre))[:, None]
    side = geom.unit(np.cross(out, geom.unit(rng.normal(size=(N, 3)))))
    along = np.cross(side, out)
    # shorter by the hairline, so the forehead stays clear
    room = _smooth(hairline.query(root)[0] / 0.05)[:, None]
    long = (0.008 + 0.010 * room) * rng.uniform(0.8, 1.25, (N, 1))
    wide = long * rng.uniform(0.8, 1.2, (N, 1))
    lean = np.radians(rng.uniform(8, 26, (N, 1)))
    up = along * np.cos(lean) + out * np.sin(lean)
    low = root - out * 0.002 - up * long * 0.25
    base = len(V)
    # wound to face outward
    p.V = np.concatenate([V, low - side * wide, low + side * wide, low + side * wide + up * long * 1.5, low - side * wide + up * long * 1.5])
    i = base + np.arange(N)
    cards = np.stack([i, i + N, i + 2 * N, i + 3 * N], axis=1)
    facing = np.einsum("ij,ij->i", np.cross(p.V[cards[:, 1]] - p.V[cards[:, 0]], p.V[cards[:, 3]] - p.V[cards[:, 0]]), out)
    tile = np.asarray(COILS)[rng.integers(len(COILS), size=N)]
    cuv = np.stack([tile + COIL_SIZE * np.array([a, b]) for a, b in ((0, 1), (1, 1), (1, 0), (0, 0))], axis=1)
    back = facing < 0
    cards[back], cuv[back] = cards[back][:, ::-1], cuv[back][:, ::-1]
    p.quads, p.quad_uvs = np.concatenate([q, cards]), np.concatenate([p.quad_uvs, cuv])


def shape_hair(p: Proxy, style: str, ctx) -> None:
    """Styles the source set lacks, made from the nearest one it has."""
    V = p.V
    brow = float(ctx.P0[ctx.mh.base.group_verts("helper-l-eye"), 1].mean()) + 0.02
    axis = np.array([0.0, 0.0, float(V[:, 2].mean())])
    if style == "curly":
        # ringlets: each lock a coil of its own, looser toward the crown
        away = V - (axis + [0, brow, 0])
        out = away / np.linalg.norm(away, axis=1, keepdims=True)
        a = np.arctan2(V[:, 0], V[:, 2] - axis[2])
        top = float(V[:, 1].max())
        fall = top - V[:, 1]
        loose = _smooth((fall - 0.015) / 0.09)
        lock = np.floor(a * 26 / (2 * np.pi))
        turn = fall / 0.034 * 2 * np.pi + 2.4 * lock + 0.8 * np.sin(5 * lock)
        side = np.stack([np.cos(a), np.zeros_like(a), -np.sin(a)], axis=1)
        V = V + out * (loose * (0.013 + 0.0075 * np.sin(turn)))[:, None] + side * (loose * 0.006 * np.cos(turn))[:, None]
    if style in ("wavy", "longStraight"):
        # the source peaks at the crown
        V[:, 1] -= 0.6 * np.maximum(V[:, 1] - (float(ctx.P0[ctx.mh.base.group_verts("body"), 1].max()) + 0.007), 0.0)
    if style == "wavy":
        ear = brow - 0.01
        fall = np.maximum(ear - V[:, 1], 0.0)
        a = np.arctan2(V[:, 0], V[:, 2] - axis[2])
        w = 0.0055 * _smooth(fall / 0.12)
        s = np.sin(fall / 0.085 * 2 * np.pi + 2.5 * np.sin(7 * a) + 4 * np.cos(3 * a))
        V[:, 0] += w * s * np.sin(a) + 0.6 * w * np.cos(fall / 0.075 * 2 * np.pi + 3 * np.sin(9 * a + 1))
        V[:, 2] += w * s * np.cos(a)
        V[:, 1] += 0.33 * np.maximum(fall - 0.08, 0.0)
    p.V = V


# creator style -> the proxy it is made from
HAIR = {
    "short": "short02", "sidePart": "short03", "bob": "bob02", "longStraight": "long01",
    "ponytail": "ponytail01", "braids": "braid01", "afro": "afro01",
    "curly": "bob02", "wavy": "long01", "bun": "ponytail01",
}
COARSE = ("short03", "bob02", "long01")


def hair_parts(ctx) -> list[Part]:
    out = []
    for style, source in HAIR.items():
        p = Proxy(ctx, cc0_folder(ctx.system, "hair", source))
        if source in COARSE:
            rounder(p)
        if style == "curly":
            rounder(p)
        if style == "bun":
            knot(p, ctx)
        if style == "afro":
            afro(p, ctx)
        shape_hair(p, style, ctx)
        p.split()
        out.append(Part(
            name=f"Hair_{style}", positions=p.P, tris=p.tris, uvs=p.uv, weld=p.weld,
            material=Material(f"Hair_{style}", color=(0.2, 0.13, 0.09, 1), roughness=0.5, double_sided=True, role="hair"),
            kind="hair", bind_surface="head", visible=(style == "short"),
            meta={"id": style, "offset": "world", "texture": f"hair_{source}",
                  # coils scatter light every way; they do not shine
                  **({"sheen": 0.12} if style == "afro" else {})},
        ))
    return out


# where each piece sits in face_details.jpg: x, y, w, h of the unit square, and the v range it shows
DETAIL_TILES = {"lash": (0.0, 0.0, 0.5, 0.5, 0.0, 1.0), "iris": (0.5, 0.0, 0.5, 0.5, 0.0, 1.0)}
BROWS = {"natural": "eyebrow001", "arched": "eyebrow002", "straight": "eyebrow005", "bold": "eyebrow008"}
for _i, _style in enumerate(BROWS):
    DETAIL_TILES[_style] = (0.5 * (_i % 2), 0.5 + 0.25 * (_i // 2), 0.5, 0.25, 0.27, 0.9)


def to_tile(uv: np.ndarray, tile: str) -> np.ndarray:
    x, y, w, h, v0, v1 = DETAIL_TILES[tile]
    return np.stack([x + w * uv[:, 0], y + h * (uv[:, 1] - v0) / (v1 - v0)], axis=1)


def brow_parts(ctx) -> list[Part]:
    out = []
    for style, source in BROWS.items():
        p = Proxy(ctx, cc0_folder(ctx.system, "eyebrows", source)).split()
        out.append(Part(
            name=f"Brows_{style}", positions=p.P, tris=p.tris, uvs=to_tile(p.uv, style), weld=p.weld,
            material=Material("Brow", color=(0.16, 0.11, 0.08, 1), roughness=0.8, alpha_blend=True, role="brow"),
            kind="brows", bind_surface="head", visible=(style == "natural"), meta={"id": style},
        ))
    return out


def lash_parts(ctx) -> list[Part]:
    p = Proxy(ctx, cc0_folder(ctx.system, "eyelashes", "eyelashes01")).split()
    return [Part(
        name="Lashes", positions=p.P, tris=p.tris, uvs=to_tile(p.uv, "lash"), weld=p.weld,
        material=Material("Lash", color=(0.03, 0.022, 0.02, 1), roughness=0.8, double_sided=True, alpha_blend=True, role="lash"),
        kind="lashes", bind_surface="head",
    )]
