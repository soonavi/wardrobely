"""Makes app/assets/avatar/fabric_*.jpg, the relief of every cloth the avatar wears.

    python tools/fabric-maps/build.py --cache /tmp/polyhaven --out app/assets/avatar

Needs numpy, scipy and pillow (tools/avatar-build/requirements.txt) and, the
first time, a connection to Poly Haven (CC0). Same inputs, same files.

One picture per fabric, all three channels data, not colour:
  R, G  slope of the surface along u (right) and v (down), in units of four
        times the fabric's own average slope, 0.5 = flat. Slopes, not normals:
        they add up correctly when several reliefs are laid over each other.
  B     how light the cloth is here against its surroundings: 0.5 = average,
        1.0 = twice as light. No hue: that comes from the garment.
Anything broader than a couple of centimetres is taken out of the scan, or the
eye finds the same blotch repeated across a chest.
`fabric_rumple.jpg` is the same for creases (R, G) with a slow blotch in B.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
from io import BytesIO

import numpy as np
from PIL import Image
from scipy import ndimage

from wrinkles import rumple

# out: (Poly Haven id, pixels, side of the piece used in mm or None for all of it,
#       widest feature kept in mm, turn 90 degrees)
SCANS = {
    "jersey": ("cotton_jersey", 512, 130, 12, False),
    "melange": ("jogging_melange", 1024, None, 30, False),
    "denim": ("denim_fabric_03", 1024, None, 14, False),
    "poplin": ("stretch_poplin", 512, 110, 8, False),
    "linen": ("rough_linen", 1024, None, 25, False),
    "satin": ("crepe_satin", 512, 130, 10, False),
    "crepe": ("crepe_georgette", 512, 130, 10, False),
    "twill": ("terlenka", 512, 130, 10, False),
    "nylon": ("bi_stretch", 512, 130, 10, False),
    "wool": ("caban", 512, 180, 20, False),
    "tweed": ("poly_wool_herringbone", 1024, None, 25, False),
    "corduroy": ("ribbed_corduroy", 512, None, 12, False),
    "velvet": ("velour_velvet", 512, 180, 25, False),
    "suede": ("scuba_suede", 512, 130, 15, False),
    "leather": ("brown_leather", 1024, None, 25, False),
    "fleece": ("polar_fleece", 512, None, 25, False),
    "teddy": ("curly_teddy_natural", 512, None, 45, False),
    "knit": ("knitted_fleece", 1024, None, 12, False),
    "canvas": ("hessian_380", 512, None, 20, False),
    "pique": ("waffle_pique_cotton", 512, None, 20, False),
}
SCAN_RES = "2k"


def curl(url: str) -> bytes:
    return subprocess.run(["curl", "-sSf", "--retry", "3", url], check=True, capture_output=True).stdout


def fetch(cache: str, asset: str, kind: str, suffix: str) -> np.ndarray:
    path = os.path.join(cache, f"{asset}_{suffix}.jpg")
    if not os.path.exists(path):
        files = json.loads(curl(f"https://api.polyhaven.com/files/{asset}"))
        data = curl(files[kind][SCAN_RES]["jpg"]["url"])
        with open(path, "wb") as f:
            f.write(data)
    return np.asarray(Image.open(path).convert("RGB"), dtype=np.float64) / 255.0


def width_mm(cache: str, asset: str) -> float:
    path = os.path.join(cache, f"{asset}.json")
    if not os.path.exists(path):
        with open(path, "wb") as f:
            f.write(curl(f"https://api.polyhaven.com/info/{asset}"))
    with open(path) as f:
        return float(json.load(f)["dimensions"][0])


def blur(a: np.ndarray, sigma: float) -> np.ndarray:
    return ndimage.gaussian_filter(a, (sigma, sigma) + (0,) * (a.ndim - 2), mode="wrap")


def resize(a: np.ndarray, size: int) -> np.ndarray:
    return np.stack([np.asarray(Image.fromarray(a[..., k].astype(np.float32)).resize((size, size), Image.LANCZOS)) for k in range(a.shape[2])], -1)


def cut_tile(a: np.ndarray, n: int) -> np.ndarray:
    """An n x n piece whose edges meet, by dissolving a margin into the far side."""
    m = n // 6
    a = a[: n + m, : n + m].copy()
    for axis in (0, 1):
        t = (np.arange(m) + 0.5) / m
        w = (t * t * (3 - 2 * t)).reshape([-1, 1, 1] if axis == 0 else [1, -1, 1])
        head, tail = np.take(a, range(m), axis), np.take(a, range(n, n + m), axis)
        # Two unrelated weaves averaged go flat; dividing by this keeps the relief as deep as elsewhere.
        mix = (head * w + tail * (1 - w)) / np.sqrt(w ** 2 + (1 - w) ** 2)
        a = np.concatenate([mix, np.take(a, range(m, n), axis)], axis)
    return a


def encode(slope_u: np.ndarray, slope_v: np.ndarray, light: np.ndarray) -> np.ndarray:
    """light: relative, 0 = average."""
    rms = np.sqrt((slope_u ** 2 + slope_v ** 2).mean() / 2)
    return np.stack([0.5 + slope_u / rms / 8, 0.5 + slope_v / rms / 8, 0.5 + light / 2], -1)


def from_scan(cache: str, spec: tuple) -> np.ndarray:
    asset, size, piece, widest, turn = spec
    normal = fetch(cache, asset, "nor_gl", "nor") * 2 - 1
    colour = fetch(cache, asset, "Diffuse", "diff")
    n = len(normal)
    per_mm = n / width_mm(cache, asset)
    z = np.maximum(normal[..., 2], 0.2)
    lum = (colour ** 2.2) @ np.array([0.2126, 0.7152, 0.0722])
    lum = resize(lum[..., None], n)[..., 0] if len(lum) != n else lum
    # Image y runs down, the scan's green channel up.
    a = np.stack([-normal[..., 0] / z, normal[..., 1] / z, np.zeros_like(z)], -1)
    s = widest / 2.5 * per_mm
    a -= blur(a, s)
    a[..., 2] = lum / np.maximum(blur(lum, s), 1e-4) - 1
    if turn:
        a = np.stack([np.rot90(a[..., 1]), -np.rot90(a[..., 0]), np.rot90(a[..., 2])], -1)
    if piece:
        a = cut_tile(a, int(round(piece * per_mm)))
    a = resize(a, size)
    return encode(a[..., 0], a[..., 1], a[..., 2])


def slopes(h: np.ndarray, per_unit: float) -> tuple[np.ndarray, np.ndarray]:
    return (np.roll(h, -1, 1) - np.roll(h, 1, 1)) / 2 * per_unit, (np.roll(h, -1, 0) - np.roll(h, 1, 0)) / 2 * per_unit


def knit(size: int, across: int, down: int, rib: int = 0, seed: int = 3) -> np.ndarray:
    """Stockinette: columns of V-shaped stitches of plied yarn, each tucked under the
    one above. With `rib`, that many columns stand out and as many fall back."""
    S = 2
    n = size * S
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:n, 0:n] / n
    wobble = lambda s, a: a * (lambda q: q / q.std())(ndimage.gaussian_filter(rng.standard_normal((n, n)), n / s, mode="wrap"))
    col = x * across + wobble(across * 1.2, 0.035)
    row = y * down + wobble(down * 1.2, 0.045)
    stitch = np.floor(col)
    cx = np.abs(col - stitch - 0.5) * 2          # 0 at the V's point line, 1 between columns
    depth = np.full((n, n), -1.0)
    ply = np.zeros((n, n))
    for k in (-1, 0, 1, 2):
        r = row - np.floor(row) + k - 0.5        # down from the top of this stitch
        # One leg: from the foot of the V, at the bottom middle, up and outwards.
        along = r * 0.86 + cx * 0.42
        off = cx * 0.92 - 0.46 - (0.55 - r) * 0.42
        body = 1 - (off / 0.47) ** 2
        ends = np.clip(1 - (np.abs(r - 0.35) / 0.95) ** 4, 0, 1)
        h = np.where(body > 0, np.sqrt(np.maximum(body, 0)), 0) * ends - 0.22 * r
        better = h > depth
        depth = np.where(better, h, depth)
        ply = np.where(better, np.sin((along * 2.6 + off * 1.5) * 2 * np.pi), ply)
    h = np.maximum(depth, -0.35) + 0.09 * ply
    fuzz = ndimage.gaussian_filter(rng.standard_normal((n, n)), 1.2, mode="wrap")
    h = h + 0.05 * fuzz / fuzz.std()
    if rib:
        wave = np.cos(np.pi * (col + 0.0) / rib)
        h = h * (0.75 + 0.25 * wave) + 1.6 * np.tanh(wave * 1.8)
    u, v = slopes(ndimage.gaussian_filter(h, 0.8, mode="wrap"), 1.0)
    shade = h - ndimage.gaussian_filter(h, n / across * 0.7, mode="wrap")
    light = 0.20 * shade / shade.std() + 0.05 * fuzz / fuzz.std()
    a = resize(np.stack([u, v, np.clip(light, -0.75, 0.6)], -1), size)
    return encode(a[..., 0], a[..., 1], a[..., 2])


def quilt(size: int, down: int = 4, seed: int = 9) -> np.ndarray:
    """Baffles filled with down: round between two lines of stitching, puckered along them."""
    rng = np.random.default_rng(seed)
    y, x = np.mgrid[0:size, 0:size] / size
    noise = lambda sx, sy: (lambda q: q / q.std())(ndimage.gaussian_filter(rng.standard_normal((size, size)), (sy, sx), mode="wrap"))
    row = y * down + 0.012 * noise(18, 18)
    t = row - np.floor(row)
    puff = np.sqrt(np.maximum(1 - (2 * t - 1) ** 2, 0)) ** 0.8
    near = 1 - np.abs(2 * t - 1)
    pucker = noise(5, 14) * np.exp(-near / 0.35) * 0.10 * np.clip(near / 0.06, 0, 1)
    h = (puff + pucker + 0.05 * noise(14, 9) * puff) * 0.5
    u, v = slopes(ndimage.gaussian_filter(h, 1.3, mode="wrap"), 1.0)
    light = -0.35 * np.exp(-near / 0.05) + 0.03 * noise(2, 2)
    # The stitching turns sharply; the rest of the picture sets the scale.
    a = encode(np.clip(u, -0.05, 0.05), np.clip(v, -0.05, 0.05), light - light.mean())
    return np.clip(a, 0, 1)


def creases(size: int) -> np.ndarray:
    h = rumple(size)
    u, v = slopes(h, size)
    rng = np.random.default_rng(5)
    blotch = sum(w * (lambda q: q / q.std())(ndimage.gaussian_filter(rng.standard_normal((size, size)), s, mode="wrap")) for s, w in ((28, 1.0), (10, 0.6), (3, 0.3)))
    return encode(u, v, np.clip(blotch / blotch.std() * 0.3, -1, 1))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", required=True, help="where the Poly Haven downloads are kept")
    ap.add_argument("--out", required=True)
    ap.add_argument("--only", help="comma-separated names")
    args = ap.parse_args()
    os.makedirs(args.cache, exist_ok=True)
    os.makedirs(args.out, exist_ok=True)
    jobs = {name: (lambda s=spec: from_scan(args.cache, s)) for name, spec in SCANS.items()}
    jobs["chunky"] = lambda: knit(512, 14, 18)
    jobs["rib"] = lambda: knit(512, 32, 36, rib=2)
    jobs["quilt"] = lambda: quilt(512)
    jobs["rumple"] = lambda: creases(512)
    total = 0
    for name, make in jobs.items():
        if args.only and name not in args.only.split(","):
            continue
        a = make()
        buffer = BytesIO()
        # No chroma subsampling: the channels are three separate measurements.
        Image.fromarray(np.round(np.clip(a, 0, 1) * 255).astype(np.uint8)).save(
            buffer, "JPEG", quality=92 if name == "rumple" else 80 if len(a) > 512 else 86, subsampling=0, optimize=True)
        with open(os.path.join(args.out, f"fabric_{name}.jpg"), "wb") as f:
            f.write(buffer.getvalue())
        total += len(buffer.getvalue())
        light = a[..., 2]
        print(f"{name:9s} {len(a):5d}px {len(buffer.getvalue()) / 1024:6.0f} KB  light sd {light.std() * 2:.3f}  mean {light.mean():.3f}")
    print(f"total {total / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
