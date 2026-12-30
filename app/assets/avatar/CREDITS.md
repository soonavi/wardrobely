# Where the avatar's assets come from

Everything in this folder is CC0 1.0 (public domain) or made for Selv; nothing
here requires a credit. Add a row in the same commit as a file. No file may
carry a maker's name, logo or web address: look at a new source image closely.

MakeHuman's files are read from the system asset pack the project publishes
(https://files.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip,
© MakeHuman Community, https://github.com/makehumancommunity/makehuman). Each file
used says in its own header "explicitly released as CC0 in september 2020".

## Body, skin, hair and face

| File | Source | Licence |
|---|---|---|
| Body, eyes, lashes, brows and hair in `selv-human.glb`; `skin_*.jpg`, `hair_*.jpg`, `face_details.jpg` | MakeHuman base mesh and system assets; see `tools/avatar-build/README.md`. A web address in the corner of the hair images is removed; the coils in `hair_afro01.jpg` are drawn by `tools/avatar-build` | CC0 1.0 |
| `beard.jpg`, and the beards in `selv-human.glb` | Drawn by `tools/avatar-build/selv_avatar/beard_texture.py` and `beards.py`; no picture goes in | Selv's own |

## Tops, jacket, coat (`cloth_*.jpg`, `selv-human.glb`)

Source: MakeHuman system assets, "clothes" folder, CC0 1.0.

| Shipped as | Made from |
|---|---|
| tank, tee, crop | `male_casualsuit06` |
| longsleeve, sweater, hoodie | `male_casualsuit02` |
| shirt | `male_casualsuit03` |
| jacket | `male_casualsuit05` |
| coat, blazer | `male_elegantsuit01` |
| sleeve creases only | `male_casualsuit01` |

Taken: mesh and the creases in the normal maps. Not used: the colour and
occlusion images. The meshes were cut, refitted and finished, and seams, ribs,
stitches, pockets, buttons, hood and cords were added, by
`tools/avatar-build/selv_avatar/tops.py`.

## Trousers, skirts and dresses

| File | Source | Licence |
|---|---|---|
| `cloth_jeans.jpg`, and the folds in `cloth_trousers.jpg` | MakeHuman system assets, `clothes/male_casualsuit03` (diffuse and normal maps), label and pocket emblem removed | CC0 1.0 |
| Jeans, trousers and shorts in `selv-human.glb` | the same garment's mesh, re-cut and hung by `tools/avatar-build` | CC0 1.0 |
| Leggings in `selv-human.glb` | MakeHuman system assets, `clothes/female_sportsuit01` (mesh only) | CC0 1.0 |
| `cloth_leggings.jpg`, `cloth_skirt.jpg`, `cloth_dress.jpg`; skirts and dresses | drawn and cut by `tools/avatar-build` | Selv's own |

## Shoes

| File | Source | Licence |
|---|---|---|
| Uppers of `G_sneakers`, `G_boots`, `G_flats` in `selv-human.glb` | shape of `shoes02`, `shoes03` and `shoes01`, MakeHuman system assets | CC0 1.0 |
| sandals and ballet flats in `selv-human.glb`, `shoe_plain.jpg` | built round the foot by `tools/avatar-build/selv_avatar/footwear.py` | Selv's own |
| `shoe_flats.jpg` | diffuse and normal maps of `shoes01`, an unbranded leather shoe | CC0 1.0 |
| `shoe_sneakers.jpg`, `shoe_boots.jpg` | seams, stitching and grain drawn by `tools/avatar-build/selv_avatar/footwear.py` | Selv's own |

Nothing is taken from the textures of `shoes02`, `shoes05` or `shoes06`, which
show sneaker brands.

## Cloth (`tools/fabric-maps/build.py`)

| File | What | Source | Licence | Changes |
|---|---|---|---|---|
| `fabric_jersey.jpg` | cloth relief | https://polyhaven.com/a/cotton_jersey | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_melange.jpg` | cloth relief | https://polyhaven.com/a/jogging_melange | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_denim.jpg` | cloth relief | https://polyhaven.com/a/denim_fabric_03 | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_poplin.jpg` | cloth relief | https://polyhaven.com/a/stretch_poplin | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_linen.jpg` | cloth relief | https://polyhaven.com/a/rough_linen | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_satin.jpg` | cloth relief | https://polyhaven.com/a/crepe_satin | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_crepe.jpg` | cloth relief | https://polyhaven.com/a/crepe_georgette | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_twill.jpg` | cloth relief | https://polyhaven.com/a/terlenka | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_nylon.jpg` | cloth relief | https://polyhaven.com/a/bi_stretch | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_wool.jpg` | cloth relief | https://polyhaven.com/a/caban | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_tweed.jpg` | cloth relief | https://polyhaven.com/a/poly_wool_herringbone | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_corduroy.jpg` | cloth relief | https://polyhaven.com/a/ribbed_corduroy | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_velvet.jpg` | cloth relief | https://polyhaven.com/a/velour_velvet | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_suede.jpg` | cloth relief | https://polyhaven.com/a/scuba_suede | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_leather.jpg` | cloth relief | https://polyhaven.com/a/brown_leather | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_fleece.jpg` | cloth relief | https://polyhaven.com/a/polar_fleece | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_teddy.jpg` | cloth relief | https://polyhaven.com/a/curly_teddy_natural | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_knit.jpg` | cloth relief | https://polyhaven.com/a/knitted_fleece | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_canvas.jpg` | cloth relief | https://polyhaven.com/a/hessian_380 | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_pique.jpg` | cloth relief | https://polyhaven.com/a/waffle_pique_cotton | CC0 1.0 | slopes and brightness only, colour and broad blotches removed, made to tile |
| `fabric_chunky.jpg`, `fabric_rib.jpg` | knitted stitches | drawn by `tools/fabric-maps/build.py` | Selv's own | |
| `fabric_quilt.jpg` | down baffles | drawn by `tools/fabric-maps/build.py` | Selv's own | |
| `fabric_rumple.jpg` | creases | simulated by `tools/fabric-maps/wrinkles.py` | Selv's own | |

## Light

| What | Source | Licence |
|---|---|---|
| The room the avatar is lit by (`src/features/avatar3d/human/studioRoom.data.ts`), averaged down and with its lamps removed by `tools/stage-light/build.py` | Poly Haven, "Studio Small 09", https://polyhaven.com/a/studio_small_09 | CC0 1.0 |
