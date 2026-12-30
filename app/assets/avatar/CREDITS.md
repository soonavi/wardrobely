# Avatar asset credits

| What | Source | Licence |
| --- | --- | --- |
| The room the avatar is lit by (`src/features/avatar3d/human/studioRoom.data.ts`), averaged down and with its lamps removed by `tools/stage-light/build.py` | Poly Haven, "Studio Small 09", https://polyhaven.com/a/studio_small_09 | CC0 1.0 |

## Tops, jacket, coat (`selv-human.glb`, `cloth_*.jpg`)

Source: MakeHuman 1.3.0 system assets, "clothes" folder
(https://github.com/makehumancommunity/makehuman, © MakeHuman Community).
Licence: CC0 1.0 Universal, stated in the header of each file used.

| Shipped as | Made from |
| --- | --- |
| tank, tee, crop | `male_casualsuit06` |
| longsleeve, sweater, hoodie | `male_casualsuit02` |
| shirt | `male_casualsuit03` |
| jacket | `male_casualsuit05` |
| coat | `male_elegantsuit01` |
| sleeve creases only | `male_casualsuit01` |

Taken: mesh and the creases in the normal maps. Not used: the colour and
occlusion images. The meshes were cut, refitted and finished, and seams, ribs,
stitches, pockets, buttons, hood and cords were added, by
`tools/avatar-build/selv_avatar/tops.py`.
