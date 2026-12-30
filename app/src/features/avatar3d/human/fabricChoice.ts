/**
 * fabricChoice - what a garment is made of.
 *
 * Selv knows a garment's name, colour and silhouette, not its cloth. A name
 * often says ("corduroy trousers"); when it does not, the silhouette has a
 * usual answer ("jeans" are denim, a shirt is poplin). Pure, so that the
 * guesses can be read and tested as a table. What each fabric looks like is in
 * ./fabricLibrary.ts.
 */
import type { GarmentTemplateId } from "./garmentTemplates";

export const FABRICS = [
  "jersey", "sweat", "marl", "fleece", "teddy", "denim", "poplin", "oxford", "flannel", "linen", "satin", "crepe",
  "twill", "suiting", "nylon", "quilt", "stretch", "mesh", "wool", "tweed", "corduroy", "velvet", "suede", "leather", "patent",
  "knit", "chunky", "rib", "canvas", "pique", "felt", "straw", "metal", "plastic", "rubber",
] as const;

export type FabricId = (typeof FABRICS)[number];

export type FabricChoice = {
  fabric: FabricId;
  /** Denim only: 0 raw, 0.5 ordinary, 1 worn pale. */
  wear: number;
};

export type FabricQuery = { template: GarmentTemplateId; name?: string | null; color?: string | null };

const USUAL: Record<GarmentTemplateId, FabricId> = {
  tank: "jersey", tee: "jersey", crop: "jersey", longsleeve: "jersey", shirt: "poplin", sweater: "knit", hoodie: "sweat",
  jacket: "twill", coat: "wool",
  leggings: "stretch", jeans: "denim", trousers: "twill", shorts: "twill",
  skirt_mini: "twill", skirt_midi: "crepe", skirt_maxi: "crepe", dress_mini: "crepe", dress_midi: "crepe", dress_maxi: "crepe",
  sneakers: "leather", boots: "leather", flats: "leather",
  beanie: "rib", cap: "twill", hat: "felt", sunglasses: "plastic", scarf: "knit", necklace: "metal", belt: "leather",
  watch: "metal", tote: "canvas", crossbody: "leather", backpack: "nylon",
};

/** What a thing is made of whatever its name says: nobody's necklace is velvet all the way through. */
const FIXED = new Set<GarmentTemplateId>(["sunglasses", "necklace"]);

type Rule = [RegExp, FabricId];

// In order; the first match wins. The more particular word comes first.
const NAMED: Rule[] = [
  [/\b(puffer|quilted|down (jacket|coat|vest))\b/, "quilt"],
  [/\b(suede|nubuck)\b/, "suede"],
  [/\b(patent|vinyl|pvc|latex)\b/, "patent"],
  [/\b(p?leather|leatherette|biker|moto)\b/, "leather"],
  [/\b(denim|jeans?|trucker jacket)\b/, "denim"],
  [/\b(corduroys?|cords?|needlecord)\b/, "corduroy"],
  [/\b(velvet|velour|velveteen)\b/, "velvet"],
  [/\b(sherpa|teddy|shearling|borg|boucle|bouclé|faux[- ]fur|fur)\b/, "teddy"],
  [/\b(fleece|polar)\b/, "fleece"],
  [/\b(tweed|herringbone|houndstooth|harris)\b/, "tweed"],
  [/\b(satin|silk|silky|charmeuse|sateen)\b/, "satin"],
  [/\b(linen|hemp|ramie)\b/, "linen"],
  [/\b(flannel|brushed cotton)\b/, "flannel"],
  [/\b(oxford|chambray)\b/, "oxford"],
  [/\b(piqu[eé]|polo|waffle)\b/, "pique"],
  [/\b(cable|chunky|aran|hand[- ]?knit|fisherman)\b/, "chunky"],
  [/\b(rib|ribbed)\b/, "rib"],
  [/\b(mesh|tulle|crochet)\b/, "mesh"],
  [/\b(cashmere|merino|mohair|angora|knit|knitted|knitwear|cardigan|jumper|sweater|pullover|turtleneck)\b/, "knit"],
  [/\b(canvas|duck|burlap|jute|waxed|barn jacket|chore)\b/, "canvas"],
  [/\b(chiffon|georgette|cr[eê]pe|viscose|rayon|modal|tencel|lyocell)\b/, "crepe"],
  [/\b(spandex|lycra|elastane|yoga|gym|swim|cycling|compression|performance)\b/, "stretch"],
  [/\b(nylon|polyester|gore-?tex|windbreaker|puffer|down|shell|tech|technical|waterproof|rain|raincoat|ski|bomber|anorak|parka|gilet|track|windproof)\b/, "nylon"],
  [/\b(blazer|suit|suiting|tuxedo|pinstripe|slacks|dress pants|tailored)\b/, "suiting"],
  [/\b(sweatshirt|sweatpants?|joggers?|hoodie|hoody|french terry|loopback|tracksuit)\b/, "sweat"],
  [/\b(felt)\b/, "felt"],
  [/\b(straw|raffia|panama|boater|sun hat|wicker)\b/, "straw"],
  [/\b(chinos?|gabardine|cargo|trench|twill|drill)\b/, "twill"],
  [/\b(poplin|button[- ]?(up|down)|dress shirt)\b/, "poplin"],
  [/\b(jersey|t[- ]?shirt|tee)\b/, "jersey"],
];

/** A cloth word that is really a colour, a lining or a trim. */
const NOT_THE_CLOTH = [
  /\b(denim|jean) blue\b/g,
  /\b(silk|satin|linen|leather)[- ](white|cream|brown|beige)\b/g,
  /\b[\w-]+[- ]lined\b/g,
  /\bwith .*$/g,
  /\b[\w-]+ (collar|trim|lining|cuffs?|buttons?|elbows?|straps?|sole[ds]?)\b/g,
];

const KNITTED = new Set<GarmentTemplateId>(["sweater", "beanie", "scarf"]);
const SHOES = new Set<GarmentTemplateId>(["sneakers", "boots", "flats"]);

/** Grey, and neither black nor white: the colour sweatshirts are sold in as "marl". */
function isGrey(hex: string | null | undefined): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec((hex ?? "").trim());
  if (!m) return false;
  const rgb = m.slice(1).map((h) => parseInt(h, 16));
  const hi = Math.max(...rgb), lo = Math.min(...rgb);
  return hi - lo < 22 && hi > 88 && hi < 215;
}

function denimWear(text: string, color: string | null | undefined): number {
  if (/\b(raw|rinse|coated|selvedge)\b/.test(text)) return 0.12;
  if (/\b(distressed|vintage|worn|ripped|faded|washed|acid|stonewash(ed)?|light wash|mom|boyfriend|90s)\b/.test(text)) return 1;
  if (/\b(black|dark|indigo|dress|skinny)\b/.test(text)) return 0.35;
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec((color ?? "").trim());
  // Nearly black denim shows little fading; nearly white has nothing left to lose.
  if (m) {
    const light = (parseInt(m[1], 16) * 0.3 + parseInt(m[2], 16) * 0.59 + parseInt(m[3], 16) * 0.11) / 255;
    if (light < 0.2 || light > 0.85) return 0.35;
  }
  return 0.6;
}

export function chooseFabric({ template, name, color }: FabricQuery): FabricChoice {
  const usual = USUAL[template];
  let text = (name ?? "").toLowerCase();
  for (const pattern of NOT_THE_CLOTH) text = text.replace(pattern, " ");
  let fabric = FIXED.has(template) ? usual : NAMED.find(([pattern]) => pattern.test(text))?.[1];

  if (!fabric && /\bwool(len)?\b/.test(text)) fabric = KNITTED.has(template) ? usual : template === "hat" || template === "cap" ? "felt" : "wool";
  fabric ??= usual;

  // The same word means another cloth on another thing.
  if (template === "watch") fabric = fabric === "leather" || fabric === "suede" || fabric === "canvas" || fabric === "nylon" ? fabric : "metal";
  if (SHOES.has(template)) {
    if (/\b(running|runners?|flyknit|primeknit|knit|mesh|trail|training)\b/.test(text)) fabric = "mesh";
    else if (/\b(wellington|wellies|rubber|rain|slides?|flip[- ]?flops?|crocs?)\b/.test(text)) fabric = "rubber";
    else if (["jersey", "nylon", "stretch", "twill"].includes(fabric)) fabric = "leather";
  }
  if (template === "beanie" && fabric === "knit") fabric = "rib";
  if (template === "dress_mini" || template === "dress_midi" || template === "dress_maxi") {
    if (fabric === "poplin" && !/\b(poplin|shirt)\b/.test(text)) fabric = "crepe";
  }
  const heathered = /\b(marl|heather(ed)?|melange|mélange|marled)\b/.test(text);
  if ((fabric === "sweat" && (heathered || isGrey(color))) || (fabric === "jersey" && heathered)) fabric = "marl";

  return { fabric, wear: fabric === "denim" ? denimWear(text, color) : 0 };
}
