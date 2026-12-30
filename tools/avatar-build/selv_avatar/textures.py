"""The images that go with the avatar, made from MakeHuman's CC0 system assets.

All are baseline JPGs: expo-gl decodes images itself with stb_image, which has
no WebP, and a PNG's alpha is premultiplied on some phones. Opacity therefore
travels as a colour channel.

* `skin_<light|dark>_<f|m>.jpg` - skin colour *relative to* the person's skin
  tone (tone = K in linear light), so one photo serves every tone near it. The
  painted-on hair stubble is taken out; it comes back in the wearer's own hair
  colour through:
* `skin_masks.jpg` - R scalp hair (and, on the lip, the mustache), G full beard, B goatee.
* `hair_<name>.jpg` - R strand brightness, G opacity.
* `face_details.jpg` - lashes, iris and brows in tiles; same channels.
* `beard.jpg` - drawn, not photographed; see `beard_texture.py`.
"""
from __future__ import annotations

import os

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

from .beard_texture import paint as paint_beard
from .proxies import BROWS, COIL_SIZE, COILS, DETAIL_TILES, HAIR, cc0_folder

K = 0.3  # must match SKIN_K in the app's humanSurface.ts
SKIN = {"light_f": ("young_caucasian_female", "young_lightskinned_female_diffuse.png"),
        "light_m": ("young_caucasian_male", "young_lightskinned_male_diffuse.png"),
        "dark_f": ("young_african_female", "young_darkskinned_female_diffuse.png"),
        "dark_m": ("young_african_male", "young_darkskinned_male_diffuse.png")}
# lines of age: what an old face has that a young one of the same make does not.
# Where the crop sits in the 2048px skin must match AGE in the app's humanSurface.ts.
AGED = (("old_caucasian_female", "old_lightskinned_female_diffuse.png", "light_f"),
        ("old_caucasian_male", "old_lightskinned_male_diffuse.png", "light_m"))
AGE_X, AGE_Y, AGE_SIZE, AGE_STOPS = 1500, 780, 512, 3.0
LUM = np.array([0.2126, 0.7152, 0.0722])


def lin(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def enc(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055)


def load(path):
    return np.asarray(Image.open(path).convert("RGB"), dtype=np.float32) / 255.0


def save(path, img, quality, chroma=False):
    out = Image.fromarray((np.clip(img, 0, 1) * 255 + 0.5).astype(np.uint8))
    out.save(path, quality=quality, subsampling=2 if chroma else 0, optimize=True, progressive=False)


def rasterise(uv, tris, values, size):
    """Paint per-vertex `values` (n, c) into UV space."""
    out = np.zeros((size, size, values.shape[1]), dtype=np.float32)
    P = uv * size - 0.5
    for t in tris:
        a, b, c = P[t]
        x0, y0 = np.floor(np.minimum(np.minimum(a, b), c)).astype(int) - 1
        x1, y1 = np.ceil(np.maximum(np.maximum(a, b), c)).astype(int) + 2
        x0, y0 = max(x0, 0), max(y0, 0)
        X, Y = np.meshgrid(np.arange(x0, min(x1, size)), np.arange(y0, min(y1, size)))
        d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
        if abs(d) < 1e-9 or X.size == 0:
            continue
        v = ((X - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (Y - a[1])) / d
        w = ((b[0] - a[0]) * (Y - a[1]) - (X - a[0]) * (b[1] - a[1])) / d
        inside = (v > -0.05) & (w > -0.05) & (v + w < 1.05)
        val = values[t[0]] * (1 - v - w)[..., None] + values[t[1]] * v[..., None] + values[t[2]] * w[..., None]
        out[Y[inside], X[inside]] = val[inside]
    return out


def fill(img, known, sigma):
    """Continue the known part of `img` smoothly under the rest."""
    k = known.astype(np.float32)
    small = lambda a: ndi.zoom(a, 0.25, order=1)
    kk = ndi.gaussian_filter(small(k), sigma / 4)
    # out of reach of anything known, settle on the average
    far = 1e-3
    cols = [(ndi.gaussian_filter(small(img[..., i] * k), sigma / 4) + far * img[known, i].mean()) / (kk + far)
            for i in range(img.shape[2])]
    return np.stack([ndi.zoom(c, img.shape[0] / c.shape[0], order=1) for c in cols], axis=-1)


def ageing(sysdir, scalp):
    """Half is no change; each way from it, up to half of AGE_STOPS darker or
    lighter. Red is a woman's face, green a man's. No colour is kept, so one
    image serves every skin tone."""
    def lines(folder, file):
        L = np.log2(np.maximum(lin(load(os.path.join(cc0_folder(sysdir, "skins", folder), file))) @ LUM, 1e-3))
        return L - ndi.gaussian_filter(L, 26)
    size = scalp.shape[0]
    assert size == 2048
    clear = 1 - np.clip(ndi.gaussian_filter(ndi.binary_dilation(scalp, iterations=30).astype(np.float32), 12) * 2, 0, 1)
    crop = np.s_[AGE_Y:AGE_Y + AGE_SIZE, AGE_X:AGE_X + AGE_SIZE]
    edge = np.minimum(np.arange(AGE_SIZE), np.arange(AGE_SIZE)[::-1]) / 40
    edge = np.clip(np.minimum(edge[:, None], edge[None]), 0, 1)
    out = np.full((AGE_SIZE, AGE_SIZE, 3), 0.5, dtype=np.float32)
    for i, (folder, file, young) in enumerate(AGED):
        # both have lips, nostrils and eyelids; only the lines should be left
        d = lines(folder, file) - lines(*SKIN[young])
        out[..., i] += (np.clip(d, -1.4, 0.7) * clear)[crop] * edge / AGE_STOPS
    return out


def beard_masks(ctx, body, size):
    from .extras import Face, beard_field

    f = Face(ctx)
    V = body.positions
    lips = 1.0 - np.asarray(body.colors)[:, 1]
    lips = lips / max(lips.max(), 1e-9)
    head = V[:, 1] > ctx.joint("neck_01")[1] - 0.03
    vals = np.stack([np.where(head, beard_field(f, s, V, lips), -1.0) for s in ("full", "goatee", "mustache")], axis=1)
    near = np.nonzero(head)[0]
    tris = body.tris[np.isin(body.tris, near).all(axis=1)]
    img = rasterise(body.uvs, tris, vals + 1.0, size) - 1.0
    return np.clip(img / np.array([0.014, 0.006, 0.004]), 0, 1) ** 1.2


def scalp_field(ctx, body, size):
    """Radians above the hairline, painted over the head."""
    from .head import Head, hairline

    h = Head(ctx)
    d = body.positions - h.C
    phi = np.arctan2(d[:, 1], np.hypot(d[:, 0], d[:, 2]))
    f = phi - hairline(np.arctan2(d[:, 0], d[:, 2]))
    head = body.positions[:, 1] > ctx.joint("neck_01")[1] - 0.05
    near = np.nonzero(head)[0]
    tris = body.tris[np.isin(body.tris, near).all(axis=1)]
    return rasterise(body.uvs, tris, np.where(head, f, -1.0)[:, None] + 2.0, size)[..., 0] - 2.0


def build(ctx, body, out: str) -> dict[str, int]:
    os.makedirs(out, exist_ok=True)
    sysdir = ctx.system
    imgs = {k: lin(load(os.path.join(cc0_folder(sysdir, "skins", folder), file))) for k, (folder, file) in SKIN.items()}
    size = imgs["dark_m"].shape[0]
    s = size / 2048

    # ---- scalp: read off the darkest hair, where skin and hair differ most
    dark = imgs["dark_m"] @ LUM
    face = dark[int(990 * s):int(1090 * s), int(1650 * s):int(1700 * s)]
    D = np.clip(1.15 - dark / np.median(face), 0, 1)
    head = np.zeros_like(D)
    head[int(330 * s):int(1770 * s), int(1290 * s):int(2020 * s)] = 1
    soft = ndi.gaussian_filter(D, 7 * s) * head
    blobs, _ = ndi.label(soft > 0.42)
    keep = {blobs[int(y * s), int(1480 * s)] for y in (620, 1450)} - {0}
    scalp = np.isin(blobs, list(keep))
    scalp = ndi.binary_fill_holes(scalp)
    above = scalp_field(ctx, body, size)
    ragged = ndi.gaussian_filter(np.random.default_rng(4).standard_normal(D.shape), 5 * s)
    region = np.clip((above + 0.05 * ragged / ragged.std()) / 0.30, 0, 1) ** 1.3
    rng = np.random.default_rng(5)
    grain = ndi.gaussian_filter(rng.standard_normal(D.shape), 0.55 * s)
    grain = grain / grain.std()
    density = np.clip(region * (0.86 + 0.14 * grain) + 0.35 * grain * region * (1 - region), 0, 1)
    follicle = np.clip(0.68 + 0.26 * grain, 0, 1)
    beard = beard_masks(ctx, body, size)
    beard = beard * follicle[..., None]
    masks = np.stack([np.maximum(density, beard[..., 2]), beard[..., 0], beard[..., 1]], axis=2)
    lip = np.argwhere(beard[..., 2] > 0.2) / size
    print("  mustache uv", lip.min(axis=0)[::-1].round(3), lip.max(axis=0)[::-1].round(3))
    save(os.path.join(out, "skin_masks.jpg"), masks, 72)

    # ---- skin
    grown = ndi.binary_dilation(scalp, iterations=int(46 * s)) | (above > -0.12)
    blend = np.clip(ndi.gaussian_filter(grown.astype(np.float32), 14 * s) * 1.3 - 0.1, 0, 1)[..., None]
    V = body.positions
    skinny = rasterise(body.uvs, body.tris, np.ones((len(V), 1), dtype=np.float32), size)[..., 0] > 0
    for name, img in imgs.items():
        known = skinny & ~grown & (head > 0)
        tone = np.median(img[int(960 * s):int(1160 * s), int(1650 * s):int(1700 * s)].reshape(-1, 3), axis=0)
        crown = np.clip((above + 0.1) / 0.45, 0, 1)[..., None]
        img = img * (1 - blend) + (fill(img, known, 60 * s) * (1 - crown) + tone * crown) * (1 + 0.03 * grain[..., None]) * blend
        # the base layer is always worn; there is nothing to show beneath it
        for x0, y0, x1, y1 in ((600, 560, 960, 670), (640, 1080, 930, 1330)):
            box = np.zeros((size, size), dtype=np.float32)
            box[int(y0 * s):int(y1 * s), int(x0 * s):int(x1 * s)] = 1
            box = ndi.gaussian_filter(box, 14 * s)[..., None]
            img = img * (1 - box) + np.stack([ndi.gaussian_filter(img[..., i], 45 * s) for i in range(3)], -1) * box
        # the photographed models' legs are redder than their faces; meet halfway
        broad = fill(img, skinny, 70 * s)
        img = img * np.where(head[..., None] > 0, 1.0, np.clip(tone / np.maximum(broad, 1e-3), 0.5, 2.0) ** 0.6)
        # past the edge of the body, carry its colour on, so mipmaps cannot bleed the background in
        img = np.where(skinny[..., None], img, fill(img, skinny, 12 * s))
        save(os.path.join(out, f"skin_{name}.jpg"), enc(img / tone * K), 80, chroma=True)

    save(os.path.join(out, "skin_age.jpg"), ageing(sysdir, scalp), 86)

    # ---- hair
    for source in sorted(set(HAIR.values())):
        save(os.path.join(out, f"hair_{source}.jpg"), hair_image(sysdir, source), 84)

    # ---- lashes, brows, iris
    N = 1024
    sheet = np.zeros((N, N, 3), dtype=np.float32)
    def put(tile, arr):
        x, y, w, h, v0, v1 = DETAIL_TILES[tile]
        H = arr.shape[0]
        arr = arr[int(v0 * H):int(v1 * H)]
        im = Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8)).resize((int(w * N), int(h * N)), Image.LANCZOS)
        sheet[int(y * N):int((y + h) * N), int(x * N):int((x + w) * N)] = np.asarray(im) / 255.0
    def rgba(*folder, file):
        return np.asarray(Image.open(os.path.join(cc0_folder(sysdir, *folder), file)).convert("RGBA"), dtype=np.float32) / 255.0
    for tile, path in [("lash", ("eyelashes", "eyelashes01"))] + \
                      [(k, ("eyebrows", v)) for k, v in BROWS.items()]:
        a = rgba(*path, file=path[-1] + ".png")
        put(tile, np.stack([np.full(a.shape[:2], 0.5), a[..., 3], np.zeros(a.shape[:2])], -1))
    eye = rgba("eyes", "materials", file="lightblue_eye.png")[..., :3]
    cx, cy, r = IRIS
    iris = lin(eye[cy - r:cy + r, cx - r:cx + r]) @ LUM
    yy, xx = np.mgrid[-1:1:iris.shape[0] * 1j, -1:1:iris.shape[1] * 1j]
    rad = np.hypot(xx, yy)
    mid = np.median(iris[(rad > 0.45) & (rad < 0.8)])
    put("iris", np.repeat(enc(iris / mid * 0.45)[..., None], 3, axis=2))
    save(os.path.join(out, "face_details.jpg"), sheet, 88)
    paint_beard(ctx, os.path.join(out, "beard.jpg"))
    return {f: os.path.getsize(os.path.join(out, f)) for f in sorted(os.listdir(out)) if f.endswith(".jpg")}


IRIS = (722, 306, 122)  # centre and radius in the 1024px eye image


def coils(img):
    """Draw clumps of tight coils into an empty stretch of the afro's image.
    The source has only loose waves and speckle. See COILS in proxies.py."""
    rng = np.random.default_rng(11)
    size = img.shape[0]
    for u, v in COILS:
        w = int(COIL_SIZE * size)
        k = 4  # drawn large, then averaged down
        shade = Image.new("L", (w * k, w * k), 0)
        solid = Image.new("L", (w * k, w * k), 0)
        ds, da = ImageDraw.Draw(shade), ImageDraw.Draw(solid)
        n = 150
        for i in range(n):
            # the lowest are dark and spread widest; the last lie on top in the light
            deep = i / n
            r = 0.40 * (1 - 0.25 * deep) * np.sqrt(rng.random())
            a = rng.uniform(0, 2 * np.pi)
            c = np.array([0.5 + r * np.cos(a), 0.5 + r * np.sin(a)])
            turn = rng.uniform(1.3, 2.6)
            t = np.linspace(0, turn * 2 * np.pi, 60)
            big = rng.uniform(0.035, 0.065) * (1 - 0.35 * t / t[-1])
            drift = rng.normal(size=2) * 0.045 * (t / t[-1])[:, None]
            flat = rng.uniform(0.45, 1.0)
            spin = rng.uniform(0, np.pi)
            x, y = big * np.cos(t + a), big * flat * np.sin(t + a)
            P = c + drift + np.stack([x * np.cos(spin) - y * np.sin(spin), x * np.sin(spin) + y * np.cos(spin)], axis=1)
            P = P * w * k
            tone = 0.16 + 0.50 * deep + rng.uniform(-0.05, 0.05)
            for j in range(len(P) - 1):
                # the near side of each turn catches the light
                lit = tone + 0.16 * np.sin(t[j] + a)
                line = [tuple(P[j]), tuple(P[j + 1])]
                ds.line(line, fill=int(255 * np.clip(lit, 0.04, 1)), width=int(0.016 * w * k))
                da.line(line, fill=255, width=int(0.016 * w * k))
        A = np.asarray(solid.resize((w, w), Image.BOX), dtype=np.float32) / 255
        L = np.asarray(shade.resize((w, w), Image.BOX), dtype=np.float32) / 255
        L = np.where(A > 0.02, L / np.maximum(A, 0.02), 0.12)
        x, y = int(u * size), int(v * size)
        img[y:y + w, x:x + w, 0] = L
        img[y:y + w, x:x + w, 1] = A

# a web address is written in one corner of each hair image, where no hair is mapped
SIGNED = {"afro01": (0, 0), "bob02": (0, 0), "braid01": (0, 0), "ponytail01": (854, 0),
          "long01": (854, 984), "short02": (854, 984), "short03": (854, 984)}


def hair_image(sysdir, source):
    folder = cc0_folder(sysdir, "hair", source)
    png = next(f for f in sorted(os.listdir(folder)) if f.endswith("_diffuse.png"))
    rgba = np.asarray(Image.open(os.path.join(folder, png)).convert("RGBA"), dtype=np.float32) / 255.0
    img = strands(rgba, 1024)
    x, y = SIGNED[source]
    corner = img[y:y + 40, x:x + 170]
    corner[:] = np.median(corner, axis=(0, 1))
    if source == "afro01":  # drawn for black hair; the full range turns blond curls to straw
        img[..., 0] = 0.5 + 0.55 * (img[..., 0] - 0.5)
        coils(img)
    return img


def strands(rgba, size):
    L, A = rgba[..., :3] @ LUM.astype(np.float32), rgba[..., 3]
    solid = A > 0.5
    lo, mid, hi = np.percentile(L[solid], [2, 50, 98])
    # every colour of source hair lands on the same scale: dark strand, body, shine
    t = np.where(L < mid, 0.5 * (L - lo) / max(mid - lo, 1e-3), 0.5 + 0.5 * (L - mid) / max(hi - mid, 1e-3))
    t = np.clip(t, 0, 1)
    around = fill(t[..., None], solid, 16)[..., 0]
    t = np.where(solid, t, around)
    # the scene lights the hair; take most of the painted-in light and shade back out
    broad = fill(t[..., None], solid, 70)[..., 0]
    t = np.clip(t - 0.75 * (broad - 0.5), 0, 1)
    f = size / L.shape[0]
    return np.stack([ndi.zoom(t, f, order=1), ndi.zoom(A, f, order=1), np.zeros((size, size), np.float32)], -1)
