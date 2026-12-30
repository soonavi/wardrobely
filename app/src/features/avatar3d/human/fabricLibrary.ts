/**
 * fabricLibrary - what each fabric looks like: which relief, how big, how
 * deep, how it takes the light. Numbers and file names only; ./fabricSurface.ts draws
 * them. The pictures (assets/avatar/fabric_*.jpg) are made by
 * tools/fabric-maps, which explains what is in their channels.
 */
import type { FabricId } from "./fabricChoice";

/** Creases, shared by every fabric. */
export const RUMPLE_MAP = "fabric_rumple";

export type Fabric = {
  /** Null for things with no weave: metal, plastic. */
  map: string | null;
  /** Side of the picture on the cloth, in metres. The scans' true sizes unless noted. */
  tile: number;
  /** Average steepness of the relief: 0.1 is a fine weave, 0.4 a cable knit. */
  relief: number;
  /** How much of the scan's light-and-dark to keep; 1 as scanned. */
  light: number;
  roughness: number;
  /** Strength of the mirror-like part of the shine; 1 is leather, cloth is far less. */
  specular: number;
  /** Light caught by loose fibres at grazing angles, 0..1, and how wide it spreads. */
  sheen: number;
  sheenRoughness: number;
  /** Steepness of the creases, and the size of the patch they repeat over, in metres. */
  rumple: number;
  rumpleTile: number;
  /** Slow unevenness of the dye, 0..1. */
  blotch: number;
  /** The undyed cross thread, for denim. */
  weft?: string;
  metalness?: number;
};

const cloth = { roughness: 0.92, specular: 0.35, sheen: 0.25, sheenRoughness: 0.6, rumple: 0.1, rumpleTile: 0.55, blotch: 0.05, light: 1 };

export const FABRIC_LIBRARY: Record<FabricId, Fabric> = {
  jersey: { ...cloth, map: "fabric_jersey", tile: 0.13, relief: 0.1, light: 1.6, rumple: 0.12 },
  sweat: { ...cloth, map: "fabric_melange", tile: 0.27, relief: 0.13, light: 0.35, sheen: 0.4, rumple: 0.12, rumpleTile: 0.7 },
  marl: { ...cloth, map: "fabric_melange", tile: 0.27, relief: 0.13, light: 1.5, sheen: 0.35, rumple: 0.12, rumpleTile: 0.7 },
  fleece: { ...cloth, map: "fabric_fleece", tile: 0.27, relief: 0.2, light: 1.5, sheen: 0.6, sheenRoughness: 0.75, rumple: 0.08, rumpleTile: 0.8 },
  teddy: { ...cloth, map: "fabric_teddy", tile: 0.33, relief: 0.4, light: 1.5, sheen: 0.7, sheenRoughness: 0.8, rumple: 0.05, rumpleTile: 0.8 },
  denim: { ...cloth, map: "fabric_denim", tile: 0.27, relief: 0.2, light: 0.8, roughness: 0.86, sheen: 0.12, rumple: 0.13, rumpleTile: 0.6, blotch: 0.08, weft: "#C9CDD2" },
  poplin: { ...cloth, map: "fabric_poplin", tile: 0.11, relief: 0.06, light: 1.5, roughness: 0.8, sheen: 0.15, rumple: 0.15, rumpleTile: 0.5, blotch: 0.02 },
  // A basket weave of paired threads: the sacking's structure at a tenth of a metre.
  oxford: { ...cloth, map: "fabric_canvas", tile: 0.1, relief: 0.1, light: 0.6, roughness: 0.84, sheen: 0.18, rumple: 0.14, rumpleTile: 0.5, blotch: 0.02 },
  flannel: { ...cloth, map: "fabric_wool", tile: 0.14, relief: 0.08, sheen: 0.5, rumple: 0.12 },
  linen: { ...cloth, map: "fabric_linen", tile: 0.27, relief: 0.15, light: 1.3, roughness: 0.88, sheen: 0.12, rumple: 0.22, rumpleTile: 0.45 },
  satin: { ...cloth, map: "fabric_satin", tile: 0.13, relief: 0.05, light: 0.6, roughness: 0.47, specular: 1.1, sheen: 0.4, sheenRoughness: 0.5, rumple: 0.14, rumpleTile: 0.65, blotch: 0 },
  crepe: { ...cloth, map: "fabric_crepe", tile: 0.13, relief: 0.08, light: 2, roughness: 0.78, specular: 0.4, sheen: 0.2, rumple: 0.12, rumpleTile: 0.7, blotch: 0.02 },
  twill: { ...cloth, map: "fabric_twill", tile: 0.13, relief: 0.09, light: 1, roughness: 0.86, sheen: 0.15, rumple: 0.12, rumpleTile: 0.6 },
  suiting: { ...cloth, map: "fabric_twill", tile: 0.13, relief: 0.07, light: 1.1, roughness: 0.8, sheen: 0.25, rumple: 0.06, rumpleTile: 0.8, blotch: 0.02 },
  nylon: { ...cloth, map: "fabric_nylon", tile: 0.13, relief: 0.09, light: 0.8, roughness: 0.6, specular: 0.6, sheen: 0.1, rumple: 0.17, rumpleTile: 0.3, blotch: 0 },
  // Baffles of down, 9 cm deep: drawn, not scanned.
  quilt: { ...cloth, map: "fabric_quilt", tile: 0.36, relief: 0.42, light: 0.5, roughness: 0.55, specular: 0.7, sheen: 0.1, rumple: 0.2, rumpleTile: 0.22, blotch: 0 },
  stretch: { ...cloth, map: "fabric_nylon", tile: 0.13, relief: 0.05, light: 0.5, roughness: 0.62, specular: 0.45, sheen: 0.2, rumple: 0.012, rumpleTile: 0.4, blotch: 0 },
  mesh: { ...cloth, map: "fabric_pique", tile: 0.08, relief: 0.22, light: 2.5, roughness: 0.85, sheen: 0.2, rumple: 0.02 },
  wool: { ...cloth, map: "fabric_wool", tile: 0.18, relief: 0.17, light: 1.8, roughness: 0.96, sheen: 0.55, sheenRoughness: 0.7, rumple: 0.07, rumpleTile: 0.8, blotch: 0.06 },
  tweed: { ...cloth, map: "fabric_tweed", tile: 0.27, relief: 0.17, light: 1.2, roughness: 0.95, sheen: 0.4, rumple: 0.06, rumpleTile: 0.8 },
  corduroy: { ...cloth, map: "fabric_corduroy", tile: 0.34, relief: 0.34, light: 1.6, sheen: 0.7, sheenRoughness: 0.5, rumple: 0.1, blotch: 0.1 },
  velvet: { ...cloth, map: "fabric_velvet", tile: 0.18, relief: 0.13, light: 1, sheen: 1, sheenRoughness: 0.35, rumple: 0.1, blotch: 0.12 },
  suede: { ...cloth, map: "fabric_suede", tile: 0.13, relief: 0.12, light: 0.7, roughness: 0.95, specular: 0.25, sheen: 0.5, rumple: 0.06, blotch: 0.14 },
  // Finer than the armchair it was scanned from.
  leather: { ...cloth, map: "fabric_leather", tile: 0.2, relief: 0.13, light: 0.45, roughness: 0.48, specular: 0.9, sheen: 0, rumple: 0.1, rumpleTile: 0.35, blotch: 0.1 },
  patent: { ...cloth, map: "fabric_leather", tile: 0.2, relief: 0.02, light: 0.1, roughness: 0.2, specular: 1.5, sheen: 0, rumple: 0.07, rumpleTile: 0.35, blotch: 0 },
  knit: { ...cloth, map: "fabric_knit", tile: 0.34, relief: 0.24, light: 0.8, roughness: 0.95, sheen: 0.45, sheenRoughness: 0.65, rumple: 0.08, rumpleTile: 0.75 },
  chunky: { ...cloth, map: "fabric_chunky", tile: 0.15, relief: 0.45, light: 0.7, roughness: 0.96, sheen: 0.45, sheenRoughness: 0.7, rumple: 0.05, rumpleTile: 0.9 },
  rib: { ...cloth, map: "fabric_rib", tile: 0.075, relief: 0.42, light: 0.4, roughness: 0.94, sheen: 0.35, rumple: 0.04 },
  canvas: { ...cloth, map: "fabric_canvas", tile: 0.18, relief: 0.17, light: 0.9, roughness: 0.92, sheen: 0.12, rumple: 0.08 },
  pique: { ...cloth, map: "fabric_pique", tile: 0.09, relief: 0.14, light: 1.5, sheen: 0.2 },
  felt: { ...cloth, map: "fabric_suede", tile: 0.15, relief: 0.1, light: 0.6, sheen: 0.5, rumple: 0.02 },
  straw: { ...cloth, map: "fabric_canvas", tile: 0.5, relief: 0.4, light: 1.4, roughness: 0.7, sheen: 0, rumple: 0 },
  metal: { ...cloth, map: null, tile: 1, relief: 0, light: 0, roughness: 0.32, specular: 1, sheen: 0, rumple: 0, blotch: 0, metalness: 0.5 },
  plastic: { ...cloth, map: null, tile: 1, relief: 0, light: 0, roughness: 0.22, specular: 1, sheen: 0, rumple: 0, blotch: 0 },
  rubber: { ...cloth, map: null, tile: 1, relief: 0, light: 0, roughness: 0.6, specular: 0.8, sheen: 0, rumple: 0.02, blotch: 0.03 },
};

/** The images a set of fabrics needs. */
export function fabricTextures(fabrics: readonly FabricId[]): string[] {
  if (!fabrics.length) return [];
  return Array.from(new Set([RUMPLE_MAP, ...fabrics.flatMap((f) => FABRIC_LIBRARY[f].map ?? [])]));
}
