"""Draw app/assets/avatar/beard.jpg on the head the beards are built on.

    python -m selv_avatar.beard_texture --data <mpfb2> --out ../../app/assets/avatar/beard.jpg

Entirely generated: no picture goes in. Upper half: short hairs over the whole
beard area, unrolled. Lower half: locks for the cards. R tone, G how much of
the pixel is hair, B a number per hair (a style shows the hairs numbered below
its density, so a border gets sparse instead of faint). See beards.py.
"""
from __future__ import annotations

import argparse
import os

import numpy as np
from PIL import Image, ImageDraw

from .beards import LOCKS, Unroll, area, growth, scatter
from .extras import Face

SIZE = 1024
OVER = 4                # drawn this much larger, then averaged down
HAIRS_PER_CM2 = 70


class Ink:
    """Lines with a tone and a number each, averaged down without dark fringes."""

    def __init__(self, w: int, h: int):
        self.size = (w, h)
        self.layers = [Image.new("L", (w * OVER, h * OVER)) for _ in range(3)]
        self.draw = [ImageDraw.Draw(layer) for layer in self.layers]

    def hair(self, xy: np.ndarray, width: float, tone: float, number: float) -> None:
        """`xy` in final pixels; tapers to a point."""
        pts = xy * OVER
        for i in range(len(pts) - 1):
            w = max(1, round(width * OVER * (1.0 - 0.75 * i / max(len(pts) - 1, 1))))
            seg = [tuple(pts[i]), tuple(pts[i + 1])]
            for draw, value in zip(self.draw, (255, int(255 * tone), int(255 * number))):
                draw.line(seg, fill=value, width=w)

    def image(self) -> np.ndarray:
        a, tone, number = (np.asarray(layer, dtype=np.float64) / 255 for layer in self.layers)
        w, h = self.size
        down = lambda m: m.reshape(h, OVER, w, OVER).mean(axis=(1, 3))    # noqa: E731
        alpha = down(a)
        safe = np.maximum(alpha, 1e-6)
        tone, number = np.where(alpha > 0, down(tone) / safe, 0.5), np.where(alpha > 0, down(number) / safe, 0.5)
        return np.stack([tone, alpha, number], axis=-1)


def skin_hairs(ctx) -> np.ndarray:
    face = Face(ctx)
    unroll = Unroll(face)
    c = area(face, "stubble")
    cm2 = 0.5 * np.linalg.norm(np.cross(c.V[c.T[:, 1]] - c.V[c.T[:, 0]], c.V[c.T[:, 2]] - c.V[c.T[:, 0]]), axis=1).sum() * 1e4
    rng = np.random.default_rng(5)
    p, n, _, _ = scatter(c, int(cm2 * HAIRS_PER_CM2), rng)
    d = growth(face, p, n)
    d += 0.38 * rng.standard_normal(d.shape)
    d -= n * np.einsum("ij,ij->i", d, n)[:, None]
    d /= np.linalg.norm(d, axis=1, keepdims=True)
    length = rng.uniform(0.0006, 0.0015, len(p))
    steps = [unroll(p + d * (length * k)[:, None]) for k in (0.0, 0.5, 1.0)]
    xy = np.stack(steps, axis=1) * SIZE
    ink = Ink(SIZE, SIZE // 2)
    # High numbers first, so the hairs a sparse border keeps are never hidden under ones it drops.
    number = rng.random(len(p))
    for i in np.argsort(-number):
        ink.hair(xy[i], 0.5, np.clip(rng.normal(0.5, 0.16), 0.05, 1), number[i])
    print(f"{cm2:.0f} cm2 of beard, {len(p)} hairs")
    return ink.image()


def locks() -> np.ndarray:
    rng = np.random.default_rng(9)
    ink = Ink(SIZE, SIZE // 2)
    tile = SIZE / LOCKS
    for k in range(LOCKS):
        lean = rng.uniform(-0.12, 0.12)
        for _ in range(int(rng.integers(20, 27))):
            root = rng.uniform(0.10, 0.90)
            tip = 0.5 + (root - 0.5) * rng.uniform(0.25, 0.95) + lean + rng.normal(0, 0.06)
            tip = np.clip(tip, 0.06, 0.94)
            end = rng.uniform(0.45, 0.98) ** 0.8
            t = np.linspace(0, 1, 9)
            wave = 0.03 * np.sin(t * rng.uniform(2, 5) + rng.uniform(0, 6)) * t
            x = (k + root + (tip - root) * t ** 1.4 + wave) * tile
            y = (0.012 + (end - 0.012) * t) * SIZE / 2
            ink.hair(np.stack([x, y], axis=1), rng.uniform(1.5, 2.9), np.clip(rng.choice([0.22, 0.5, 0.85], p=[0.35, 0.4, 0.25]) + rng.normal(0, 0.1), 0.03, 1), 0.0)
    return ink.image()


def paint(ctx, path: str) -> int:
    """Baseline JPG, like every other picture here; opacity is the green channel."""
    img = np.concatenate([skin_hairs(ctx), locks()], axis=0)
    Image.fromarray(np.clip(np.round(img * 255), 0, 255).astype(np.uint8)).save(path, quality=88, subsampling=0, optimize=True)
    return os.path.getsize(path)


def main() -> None:
    from .build import Context
    from .mhdata import MHData, find_data_root
    from .rig import build_rig
    from .shapes import Measurer, build_shape_basis

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", help="path to anny/data/mpfb2")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    mh = MHData(find_data_root(args.data))
    rig = build_rig(mh)
    ctx = Context(mh, rig, build_shape_basis(mh, lambda: Measurer(mh, rig.dominant, rig.names)), "")
    print(f"{args.out}: {paint(ctx, args.out) // 1024} KB")


if __name__ == "__main__":
    main()
