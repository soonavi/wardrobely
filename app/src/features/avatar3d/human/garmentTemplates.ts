/**
 * Garment templates: which silhouette a wardrobe item is drawn with.
 *
 * Selv knows a garment's category, its name and its colour — not its cut. The
 * avatar asset carries a fixed set of silhouettes (built by
 * `tools/avatar-build`); this module picks one from what the garment says
 * about itself. "Black cropped hoodie" in the `top` category is a hoodie;
 * something called only "Blue" in `bottom` is jeans, because that is the least
 * surprising thing for it to be.
 *
 * A garment can also carry an explicit `template`, which always wins — that is
 * the hook for letting people correct a wrong guess.
 */

export const GARMENT_TEMPLATES = [
  "tank", "tee", "crop", "longsleeve", "shirt", "sweater", "hoodie", "jacket", "coat",
  "leggings", "jeans", "trousers", "shorts", "skirt_mini", "skirt_midi", "skirt_maxi",
  "dress_mini", "dress_midi", "dress_maxi", "sneakers", "boots", "flats",
  "beanie", "cap", "hat", "sunglasses", "scarf", "necklace", "belt", "watch", "tote", "crossbody", "backpack",
] as const;

export type GarmentTemplateId = (typeof GARMENT_TEMPLATES)[number];

/** What a template covers, which decides what may be worn with it. */
export type TemplateCoverage = "torso" | "outer" | "legs" | "skirt" | "full" | "feet" | "accessory";

export const TEMPLATE_INFO: Record<GarmentTemplateId, { label: string; covers: TemplateCoverage }> = {
  tank: { label: "Tank top", covers: "torso" },
  tee: { label: "T-shirt", covers: "torso" },
  crop: { label: "Crop top", covers: "torso" },
  longsleeve: { label: "Long-sleeve top", covers: "torso" },
  shirt: { label: "Shirt", covers: "torso" },
  sweater: { label: "Sweater", covers: "torso" },
  hoodie: { label: "Hoodie", covers: "torso" },
  jacket: { label: "Jacket", covers: "outer" },
  coat: { label: "Coat", covers: "outer" },
  leggings: { label: "Leggings", covers: "legs" },
  jeans: { label: "Jeans", covers: "legs" },
  trousers: { label: "Trousers", covers: "legs" },
  shorts: { label: "Shorts", covers: "legs" },
  skirt_mini: { label: "Mini skirt", covers: "skirt" },
  skirt_midi: { label: "Midi skirt", covers: "skirt" },
  skirt_maxi: { label: "Maxi skirt", covers: "skirt" },
  dress_mini: { label: "Mini dress", covers: "full" },
  dress_midi: { label: "Midi dress", covers: "full" },
  dress_maxi: { label: "Maxi dress", covers: "full" },
  sneakers: { label: "Sneakers", covers: "feet" },
  boots: { label: "Boots", covers: "feet" },
  flats: { label: "Flats", covers: "feet" },
  beanie: { label: "Beanie", covers: "accessory" },
  cap: { label: "Cap", covers: "accessory" },
  hat: { label: "Brimmed hat", covers: "accessory" },
  sunglasses: { label: "Sunglasses", covers: "accessory" },
  scarf: { label: "Scarf", covers: "accessory" },
  necklace: { label: "Necklace", covers: "accessory" },
  belt: { label: "Belt", covers: "accessory" },
  watch: { label: "Watch", covers: "accessory" },
  tote: { label: "Tote bag", covers: "accessory" },
  crossbody: { label: "Crossbody bag", covers: "accessory" },
  backpack: { label: "Backpack", covers: "accessory" },
};

export function isGarmentTemplate(value: unknown): value is GarmentTemplateId {
  return typeof value === "string" && (GARMENT_TEMPLATES as readonly string[]).includes(value);
}

/** Where on the body an accessory goes. One thing fits in each place at a time. */
export type AccessoryPlace = "head" | "eyes" | "neck" | "chest" | "waist" | "wrist" | "bag";

const ACCESSORY_PLACES: Partial<Record<GarmentTemplateId, AccessoryPlace>> = {
  beanie: "head", cap: "head", hat: "head",
  sunglasses: "eyes",
  scarf: "neck",
  necklace: "chest",
  belt: "waist",
  watch: "wrist",
  tote: "bag", crossbody: "bag", backpack: "bag",
};

/** Null when the avatar has no shape for it, and so nothing it could collide with. */
export function accessoryPlace(name: string | null | undefined): AccessoryPlace | null {
  const template = pickGarmentTemplate({ category: "accessory", name });
  return template ? ACCESSORY_PLACES[template] ?? null : null;
}

/** Name of the mesh in the avatar asset for a template. */
export function templatePartName(id: GarmentTemplateId): string {
  return `G_${id}`;
}

/**
 * One template, more than one cut: a blazer is stored, filtered and layered as
 * a jacket but is not a field jacket to look at. First match wins; a name that
 * says nothing gets the template's own mesh.
 */
const CUTS: Partial<Record<GarmentTemplateId, [RegExp, string][]>> = {
  jacket: [
    [/\b(blazer|suit|tuxedo|tux|sports? ?coat|dinner jacket|tailored)\b/, "G_blazer"],
    [/\b(bomber|cardigan|leather|biker|moto|varsity|track|fleece|windbreaker|harrington|gilet|puffer|down|knit|quilted)\b/, "G_bomber"],
  ],
  flats: [
    [/\b(sandals?|slides?|flip[- ]?flops?|gladiators?|strappy)\b/, "G_sandals"],
    [/\b(loafers?|oxfords?|derby|derbies|brogues?|moccasins?|monk|clogs?|espadrilles?|(boat|deck|dress) shoes?)\b/, "G_flats"],
    [/\b(ballet|ballerinas?|flats?|pumps?|heels?|stilettos?|slingbacks?|mary[- ]?janes?|slippers?|mules?|wedges?)\b/, "G_pumps"],
  ],
};

/** The mesh for a garment: its template's, or the cut its name asks for. */
export function garmentPart(id: GarmentTemplateId, name?: string | null): string {
  const text = (name ?? "").toLowerCase();
  return CUTS[id]?.find(([pattern]) => pattern.test(text))?.[1] ?? templatePartName(id);
}

type Rule = [RegExp, GarmentTemplateId];

const LENGTH: { mini: RegExp; maxi: RegExp } = {
  mini: /\b(mini|short|micro|skater|bodycon)\b/,
  maxi: /\b(maxi|long|floor|gown|ankle)\b/,
};

// Checked in order; the first match wins. Outerwear words come before the
// tops they contain ("denim jacket" is a jacket, not jeans).
const TOP_RULES: Rule[] = [
  [/\b(coat|trench|parka|overcoat|peacoat|puffer|duster)\b/, "coat"],
  [/\b(jacket|blazer|bomber|windbreaker|gilet|anorak|shacket|cardigan)\b/, "jacket"],
  [/\b(hoodie|hoody|hooded|sweatshirt|crewneck sweat|fleece)\b/, "hoodie"],
  [/\b(sweater|jumper|knit|pullover|turtleneck|cashmere)\b/, "sweater"],
  [/\b(tank|cami|camisole|singlet|sleeveless|halter|vest top|tube)\b/, "tank"],
  [/\b(crop|cropped|bralette|bustier)\b/, "crop"],
  [/\b(long[- ]?sleeve|longsleeve|henley|thermal|base layer)\b/, "longsleeve"],
  // "t-shirt" before "shirt": a word boundary sits between the hyphen and the s.
  [/\b(t[- ]?shirt|tee)\b/, "tee"],
  [/\b(shirt|blouse|button|oxford|flannel|polo)\b/, "shirt"],
  [/\btop\b/, "tee"],
];

const BOTTOM_RULES: Rule[] = [
  [/\b(legging|leggings|tights|yoga)\b/, "leggings"],
  [/\b(shorts|bermuda|boardshort)\b/, "shorts"],
  [/\b(jean|jeans|denim)\b/, "jeans"],
  [/\b(trouser|trousers|pant|pants|slacks|chino|chinos|cargo|jogger|joggers|sweatpant|sweatpants|culotte|palazzo|wide[- ]?leg)\b/, "trousers"],
];

const SHOE_RULES: Rule[] = [
  [/\b(boot|boots|bootie|booties|chelsea|combat|doc|docs|wellington|wellingtons|wellies)\b/, "boots"],
  [/\b(flat|flats|loafer|loafers|sandal|sandals|slide|slides|heel|heels|pump|pumps|mule|mules|ballet|espadrilles?|slippers?|oxfords?|derby|derbies|brogues?|moccasins?|monk|clogs?|slingbacks?|stilettos?|wedges?|flip[- ]?flops?|mary[- ]?janes?|(boat|deck|dress) shoes?)\b/, "flats"],
  [/\b(sneaker|sneakers|trainer|trainers|runner|running|kicks|high[- ]?top)\b/, "sneakers"],
];

/** Things sold beside an accessory, or named after one, that are not worn like it. */
const NOT_WORN = /\b(wallet|card ?holder|cardholder|case|charm|keyring|key ?chain|watch (strap|band)|hair|laces|umbrella)\b/;

// Bags first: a "belt bag" is not a belt, nor a "bucket bag" a hat.
const ACCESSORY_RULES: Rule[] = [
  [/\b(backpack|back pack|rucksack|knapsack)s?\b/, "backpack"],
  [/\b(cross-?body|cross body|messenger|satchel|sling|belt bag|bum ?bag|fanny pack|camera bag|saddle bag|purse)\b/, "crossbody"],
  [/\b(tote|shopper|handbag|shoulder bag|bucket bag|hobo|bag)s?\b/, "tote"],
  [/\b(beanie|toque|bobble hat|watch cap|skull ?cap|knit(ted)? hat|wool(l?en)? hat)s?\b/, "beanie"],
  [/\b(cap|snapback|trucker)s?\b/, "cap"],
  [/\b(hat|fedora|panama|trilby|boater)s?\b/, "hat"],
  [/\b(sunglasses|sunnies|shades|aviators|wayfarers?)\b/, "sunglasses"],
  [/\b(scarf|scarves|snood|shawl|pashmina|muffler)\b/, "scarf"],
  [/\bbelts?\b/, "belt"],
  [/\b(necklace|pendant|choker|locket|chain)s?\b/, "necklace"],
  [/\b(watch|watches|chronograph|timepiece)\b/, "watch"],
];

function firstMatch(rules: Rule[], text: string): GarmentTemplateId | null {
  for (const [pattern, id] of rules) if (pattern.test(text)) return id;
  return null;
}

function byLength(text: string, prefix: "skirt" | "dress"): GarmentTemplateId {
  if (LENGTH.maxi.test(text)) return `${prefix}_maxi` as GarmentTemplateId;
  if (LENGTH.mini.test(text)) return `${prefix}_mini` as GarmentTemplateId;
  return `${prefix}_midi` as GarmentTemplateId;
}

export type TemplateQuery = {
  /** Wardrobe category: top | bottom | dress | outerwear | shoes | accessory. */
  category?: string | null;
  /** Avatar slot, when the category is not known. */
  slot?: "top" | "bottom" | "shoes" | "accessory" | "outer" | null;
  name?: string | null;
  /** Legacy flag from the primitive avatar: this top is a dress. */
  long?: boolean;
  /** Explicit choice; wins when it names a real template. */
  template?: string | null;
};

/**
 * The silhouette for a garment, or `null` when nothing in the asset can stand
 * in for it. Clothes always have a likely shape; an accessory named only "Rust"
 * could be a scarf or a belt, and a guess would put the wrong thing on someone.
 */
export function pickGarmentTemplate(q: TemplateQuery): GarmentTemplateId | null {
  if (isGarmentTemplate(q.template)) return q.template;
  const text = (q.name ?? "").toLowerCase();
  const category =
    q.category ??
    (q.slot === "top" ? (q.long ? "dress" : "top") : q.slot === "outer" ? "outerwear" : q.slot ?? null);

  switch (category) {
    case "dress":
      return byLength(text, "dress");
    case "outerwear": {
      const hit = firstMatch(TOP_RULES, text);
      if (hit === "coat" || hit === "jacket" || hit === "hoodie") return hit;
      return "jacket";
    }
    case "top": {
      if (/\b(dress|gown)\b/.test(text)) return byLength(text, "dress");
      const hit = firstMatch(TOP_RULES, text);
      // A coat filed under "top" is still drawn as one; it just occupies the top slot.
      return hit ?? "tee";
    }
    case "bottom":
      if (/\bskirt\b/.test(text)) return byLength(text, "skirt");
      return firstMatch(BOTTOM_RULES, text) ?? "jeans";
    case "shoes":
      return firstMatch(SHOE_RULES, text) ?? "sneakers";
    case "accessory":
      return NOT_WORN.test(text) ? null : firstMatch(ACCESSORY_RULES, text);
    default:
      return null;
  }
}
