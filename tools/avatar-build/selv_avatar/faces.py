"""The face controls: what each slider in the creator does to the head.

One entry per slider. `lo` and `hi` are what the two ends do, as MakeHuman
detail targets with a strength; `{s}` means both sides at once. The build turns
each into two morph targets, `F_<key>_lo` and `F_<key>_hi`, and the app drives
them by the same key (`app/src/features/creator/faceFeatures.ts`; a test there
checks that neither side has one the other lacks).

Every one is a small, local change that keeps a face a face at either end.
"""
from __future__ import annotations

import numpy as np

from .macro import detail_delta
from .mhdata import MHData


def _pair(name: str, k: float = 1.0, lo: str = "decr", hi: str = "incr") -> tuple[dict, dict]:
    return {f"{name}-{lo}": k}, {f"{name}-{hi}": k}


FEATURES: dict[str, tuple[dict[str, float], dict[str, float]]] = {
    # face
    "faceWidth": _pair("head/head-scale-horiz", 0.65),
    "fullness": _pair("head/head-fat", 0.9),
    "forehead": ({"forehead/forehead-scale-vert-decr": 0.5}, {"forehead/forehead-scale-vert-incr": 0.35}),
    "cheekbones": _pair("cheek/{s}-cheek-bones", 1.5),
    "cheeks": _pair("cheek/{s}-cheek-volume", 1.2),
    "jawWidth": _pair("chin/chin-bones", 1.4),
    "chinWidth": _pair("chin/chin-width", 1.5),
    "chinLength": _pair("chin/chin-height"),
    "chinForward": _pair("chin/chin-prominent", 1.3),
    "age": _pair("head/head-age", 1.6),
    "earSize": _pair("ears/{s}-ear-scale"),
    "earTuck": _pair("ears/{s}-ear-wing"),
    # eyes and brows
    "eyeSize": _pair("eyes/{s}-eye-scale", 1.2),
    "eyeSpacing": _pair("eyes/{s}-eye-trans", 0.8, "in", "out"),
    "eyeLevel": _pair("eyes/{s}-eye-trans", 0.5, "down", "up"),
    "eyeTilt": _pair("eyes/{s}-eye-corner2", 1.5, "down", "up"),
    "eyeOpen": _pair("eyes/{s}-eye-height2", 1.3),
    "eyeLid": _pair("eyes/{s}-eye-eyefold", 1.6, "down", "up"),
    "eyeInner": _pair("eyes/{s}-eye-epicanthus", 1.0, "out", "in"),
    "eyeBags": _pair("eyes/{s}-eye-bag", 1.3),
    "browLevel": _pair("eyebrows/eyebrows-trans", 0.9, "down", "up"),
    "browAngle": _pair("eyebrows/eyebrows-angle", 0.6, "down", "up"),
    # nose
    "noseLength": _pair("nose/nose-scale-vert", 1.2),
    "noseWidth": _pair("nose/nose-scale-horiz"),
    "noseForward": _pair("nose/nose-scale-depth"),
    "noseBridge": ({"nose/nose-hump-decr": 0.7, "nose/nose-curve-concave": 0.6},
                   {"nose/nose-hump-incr": 0.7, "nose/nose-curve-convex": 0.6}),
    "noseBridgeWidth": _pair("nose/nose-width1", 1.7),
    "noseTip": _pair("nose/nose-point-width", 1.4),
    "noseTipAngle": _pair("nose/nose-point", 1.0, "down", "up"),
    "nostrils": ({"nose/nose-nostrils-width-decr": 0.8, "nose/nose-flaring-decr": 0.5},
                 {"nose/nose-nostrils-width-incr": 0.8, "nose/nose-flaring-incr": 0.5}),
    # mouth
    "mouthWidth": _pair("mouth/mouth-scale-horiz"),
    "mouthLevel": _pair("mouth/mouth-trans", 0.8, "down", "up"),
    "upperLip": ({"mouth/mouth-upperlip-height-decr": 0.8, "mouth/mouth-upperlip-volume-decr": 0.6},
                 {"mouth/mouth-upperlip-height-incr": 0.8, "mouth/mouth-upperlip-volume-incr": 0.6}),
    "lowerLip": ({"mouth/mouth-lowerlip-height-decr": 0.8, "mouth/mouth-lowerlip-volume-decr": 0.6},
                 {"mouth/mouth-lowerlip-height-incr": 0.8, "mouth/mouth-lowerlip-volume-incr": 0.6}),
    "mouthCorners": _pair("mouth/mouth-angles", 0.8, "down", "up"),
}


def feature_targets(mh: MHData) -> dict[str, np.ndarray]:
    def total(parts: dict[str, float]) -> np.ndarray:
        out = np.zeros_like(mh.base.verts)
        for name, k in parts.items():
            for side in ("l", "r") if "{s}" in name else ("",):
                out = out + k * detail_delta(mh, name.replace("{s}", side))
        return out

    out = {}
    for key, (lo, hi) in FEATURES.items():
        out[f"F_{key}_lo"], out[f"F_{key}_hi"] = total(lo), total(hi)
    return out
