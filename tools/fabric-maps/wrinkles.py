"""A tileable patch of rumpled cloth, by actually rumpling some.

A periodic sheet of springs is laid in a box a few percent smaller than itself
and allowed to relax. It has to buckle, and it does so the way cloth does: soft
crossing folds with pinched ends, not the blobs that smoothed noise gives.
"""
from __future__ import annotations

import numpy as np
from scipy import ndimage

# (dx, dy, stiffness): edges and diagonals hold the weave, long links resist bending.
LINKS = [(1, 0, 1.0), (0, 1, 1.0), (1, 1, 0.35), (1, -1, 0.35), (2, 0, 0.45), (0, 2, 0.45), (4, 0, 0.30), (0, 4, 0.30), (3, 3, 0.2), (3, -3, 0.2)]


def _relax(P: np.ndarray, box: np.ndarray, rest_unit: np.ndarray, steps: int, flatten: float) -> np.ndarray:
    total = 2 * sum(s for *_, s in LINKS)
    velocity = np.zeros_like(P)
    for _ in range(steps):
        move = np.zeros_like(P)
        for dx, dy, stiff in LINKS:
            d = np.roll(P, (-dy, -dx), axis=(0, 1)) - P
            d[..., :2] -= box * np.round(d[..., :2] / box)
            length = np.sqrt((d ** 2).sum(-1, keepdims=True)) + 1e-9
            rest = float(np.hypot(dx * rest_unit[0], dy * rest_unit[1]))
            # A bend link only pushes: cloth folds freely, but not to a point.
            stretch = (length - rest) / length
            if max(abs(dx), abs(dy)) > 1:
                stretch = np.minimum(stretch, 0.0)
            f = 0.5 * stiff * stretch * d
            move += f
            move -= np.roll(f, (dy, dx), axis=(0, 1))
        velocity = 0.92 * velocity + move * (1.9 / total)
        P = P + velocity
        P[..., 2] *= 1 - flatten
    return P


def rumple(size: int = 512, excess: tuple[float, float] = (0.03, 0.04), seed: int = 11) -> np.ndarray:
    """Heights, in units of the tile's width, on a size x size periodic grid."""
    rng = np.random.default_rng(seed)
    n = 64
    grid = np.stack(np.meshgrid(np.arange(n), np.arange(n)), -1) / n
    noise = ndimage.gaussian_filter(rng.standard_normal((n, n)), 2.0, mode="wrap")
    P = np.concatenate([grid, (0.006 * noise / noise.std())[..., None]], -1)
    box = np.array([1.0, 1.0])
    for steps, flatten in ((1600, 6e-3), (900, 2.4e-3), (350, 9e-4)):
        unit = (1 + np.array(excess)) / n
        P = _relax(P, box, unit, steps, flatten)
        if n >= 256:
            break
        # Twice as fine: interpolate the sheet and let it settle again.
        base = np.stack(np.meshgrid(np.arange(n), np.arange(n)), -1) / n
        offset = np.concatenate([(P[..., :2] - base + 0.5) % 1.0 - 0.5, P[..., 2:]], -1)
        c = np.stack(np.meshgrid(np.arange(2 * n), np.arange(2 * n), indexing="ij")) / 2.0
        offset = np.stack([ndimage.map_coordinates(offset[..., k], c, order=3, mode="grid-wrap") for k in range(3)], -1)
        n *= 2
        base = np.stack(np.meshgrid(np.arange(n), np.arange(n)), -1) / n
        P = np.concatenate([base + offset[..., :2], offset[..., 2:]], -1)
    # Read the sheet from above: heights where they lie, not where they were woven.
    x = np.round((P[..., 0] % 1.0) * size).astype(int) % size
    y = np.round((P[..., 1] % 1.0) * size).astype(int) % size
    total, count = np.zeros((size, size)), np.zeros((size, size))
    np.add.at(total, (y, x), P[..., 2])
    np.add.at(count, (y, x), 1.0)
    soft = lambda a: ndimage.gaussian_filter(a, size / 256 * 1.3, mode="wrap")
    return soft(total) / np.maximum(soft(count), 1e-6)
