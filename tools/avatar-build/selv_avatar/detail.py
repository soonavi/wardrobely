"""Pack a modelled garment's maps into the one image the app loads.

    R, G  tangent-space normal, x right, y towards the image's top (OpenGL)
    B     shade = neutral albedo x ambient occlusion, as sqrt(shade * 0.64)

The shade carries no colour and averages 1, because the garment is tinted to
the colour the wearer chose. `app/.../garmentDetail.ts` is the other half.
"""
from __future__ import annotations

import numpy as np
from PIL import Image
from scipy import ndimage as ndi

LUM = np.array([0.2126, 0.7152, 0.0722])


def read(path: str, size: int) -> np.ndarray:
    img = Image.open(path).convert("RGB")
    if img.size != (size, size):
        img = img.resize((size, size), Image.LANCZOS)
    return np.asarray(img, dtype=np.float64) / 255.0


def erase(img: np.ndarray, boxes, fill=None) -> np.ndarray:
    """Take a printed or stitched mark out. Boxes are x0, y0, x1, y1 of the unit
    square, v down. Each is filled from its own rim, or with `fill`."""
    h, w = img.shape[:2]
    out = img.copy()
    for x0, y0, x1, y1 in boxes:
        a, b, c, d = int(x0 * w), int(y0 * h), int(np.ceil(x1 * w)), int(np.ceil(y1 * h))
        if fill is not None:
            out[b:d, a:c] = fill
            continue
        u = np.linspace(0, 1, c - a)[None, :, None]
        v = np.linspace(0, 1, d - b)[:, None, None]
        left, right = out[b:d, max(a - 3, 0):a + 1].mean(axis=1)[:, None], out[b:d, c - 1:c + 3].mean(axis=1)[:, None]
        top, low = out[max(b - 3, 0):b + 1, a:c].mean(axis=0)[None], out[d - 1:d + 3, a:c].mean(axis=0)[None]
        wx, wy = np.minimum(u, 1 - u) + 1e-3, np.minimum(v, 1 - v) + 1e-3
        out[b:d, a:c] = ((left * (1 - u) + right * u) / wx + (top * (1 - v) + low * v) / wy) / (1 / wx + 1 / wy)
    return out


def neutral(diffuse: np.ndarray, used: np.ndarray, spread: float = 0.03, contrast: float = 1.0) -> np.ndarray:
    """An albedo's detail without its colour: linear brightness over its own
    local average, so stripes, prints and dye go and stitching and grain stay."""
    lin = np.where(diffuse <= 0.04045, diffuse / 12.92, ((diffuse + 0.055) / 1.055) ** 2.4) @ LUM
    s = spread * len(lin)
    w = ndi.gaussian_filter(used.astype(float), s)
    mean = ndi.gaussian_filter(lin * used, s) / np.maximum(w, 1e-4)
    return np.where(used, np.clip((lin + 0.02) / (mean + 0.02), 0.3, 1.8) ** contrast, 1.0)


def pack(normal: np.ndarray, shade: np.ndarray, used: np.ndarray) -> np.ndarray:
    """`used` marks the texels some triangle covers; the rest takes the colour
    of the nearest one, so nothing bleeds in at the seams."""
    shade = shade / shade[used].mean()
    out = np.dstack([normal[..., :2], np.sqrt(np.clip(shade, 0, 1.5625) * 0.64)])
    near = ndi.distance_transform_edt(~used, return_distances=False, return_indices=True)
    return out[tuple(near)]


def save(path: str, img: np.ndarray, quality: int = 86) -> int:
    import os

    Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8)).save(
        path, quality=quality, subsampling=0, optimize=True, progressive=False)  # baseline: see textures.py
    return os.path.getsize(path)
