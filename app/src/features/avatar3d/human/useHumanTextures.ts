/**
 * Loads the avatar's own images: skin, hair, brows and eyes.
 *
 * Shared by every avatar on screen and kept for the life of the app, like the
 * body itself. Importing r3f first matters: on a phone that is what teaches
 * three's TextureLoader to read bundled files.
 */
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { Asset } from "expo-asset";
import { Platform } from "react-native";

import "../r3f";
import { prepareTexture, type HumanTextures } from "./humanSurface";

export const HUMAN_TEXTURE_SOURCES: Record<string, number> = {
  skin_light_f: require("../../../../assets/avatar/skin_light_f.jpg"),
  skin_light_m: require("../../../../assets/avatar/skin_light_m.jpg"),
  skin_dark_f: require("../../../../assets/avatar/skin_dark_f.jpg"),
  skin_dark_m: require("../../../../assets/avatar/skin_dark_m.jpg"),
  skin_masks: require("../../../../assets/avatar/skin_masks.jpg"),
  skin_age: require("../../../../assets/avatar/skin_age.jpg"),
  face_details: require("../../../../assets/avatar/face_details.jpg"),
  cloth_tank: require("../../../../assets/avatar/cloth_tank.jpg"),
  cloth_tee: require("../../../../assets/avatar/cloth_tee.jpg"),
  cloth_crop: require("../../../../assets/avatar/cloth_crop.jpg"),
  cloth_longsleeve: require("../../../../assets/avatar/cloth_longsleeve.jpg"),
  cloth_shirt: require("../../../../assets/avatar/cloth_shirt.jpg"),
  cloth_sweater: require("../../../../assets/avatar/cloth_sweater.jpg"),
  cloth_hoodie: require("../../../../assets/avatar/cloth_hoodie.jpg"),
  cloth_jacket: require("../../../../assets/avatar/cloth_jacket.jpg"),
  cloth_coat: require("../../../../assets/avatar/cloth_coat.jpg"),
  cloth_blazer: require("../../../../assets/avatar/cloth_blazer.jpg"),
  cloth_bomber: require("../../../../assets/avatar/cloth_bomber.jpg"),
  beard: require("../../../../assets/avatar/beard.jpg"),
  hair_afro01: require("../../../../assets/avatar/hair_afro01.jpg"),
  hair_bob02: require("../../../../assets/avatar/hair_bob02.jpg"),
  hair_braid01: require("../../../../assets/avatar/hair_braid01.jpg"),
  hair_long01: require("../../../../assets/avatar/hair_long01.jpg"),
  hair_ponytail01: require("../../../../assets/avatar/hair_ponytail01.jpg"),
  hair_short02: require("../../../../assets/avatar/hair_short02.jpg"),
  hair_short03: require("../../../../assets/avatar/hair_short03.jpg"),
  cloth_jeans: require("../../../../assets/avatar/cloth_jeans.jpg"),
  cloth_trousers: require("../../../../assets/avatar/cloth_trousers.jpg"),
  cloth_leggings: require("../../../../assets/avatar/cloth_leggings.jpg"),
  cloth_skirt: require("../../../../assets/avatar/cloth_skirt.jpg"),
  cloth_dress: require("../../../../assets/avatar/cloth_dress.jpg"),
  shoe_sneakers: require("../../../../assets/avatar/shoe_sneakers.jpg"),
  shoe_boots: require("../../../../assets/avatar/shoe_boots.jpg"),
  shoe_flats: require("../../../../assets/avatar/shoe_flats.jpg"),
  shoe_plain: require("../../../../assets/avatar/shoe_plain.jpg"),
  fabric_canvas: require("../../../../assets/avatar/fabric_canvas.jpg"),
  fabric_chunky: require("../../../../assets/avatar/fabric_chunky.jpg"),
  fabric_corduroy: require("../../../../assets/avatar/fabric_corduroy.jpg"),
  fabric_crepe: require("../../../../assets/avatar/fabric_crepe.jpg"),
  fabric_denim: require("../../../../assets/avatar/fabric_denim.jpg"),
  fabric_fleece: require("../../../../assets/avatar/fabric_fleece.jpg"),
  fabric_jersey: require("../../../../assets/avatar/fabric_jersey.jpg"),
  fabric_knit: require("../../../../assets/avatar/fabric_knit.jpg"),
  fabric_leather: require("../../../../assets/avatar/fabric_leather.jpg"),
  fabric_linen: require("../../../../assets/avatar/fabric_linen.jpg"),
  fabric_melange: require("../../../../assets/avatar/fabric_melange.jpg"),
  fabric_nylon: require("../../../../assets/avatar/fabric_nylon.jpg"),
  fabric_pique: require("../../../../assets/avatar/fabric_pique.jpg"),
  fabric_poplin: require("../../../../assets/avatar/fabric_poplin.jpg"),
  fabric_quilt: require("../../../../assets/avatar/fabric_quilt.jpg"),
  fabric_rib: require("../../../../assets/avatar/fabric_rib.jpg"),
  fabric_rumple: require("../../../../assets/avatar/fabric_rumple.jpg"),
  fabric_satin: require("../../../../assets/avatar/fabric_satin.jpg"),
  fabric_suede: require("../../../../assets/avatar/fabric_suede.jpg"),
  fabric_teddy: require("../../../../assets/avatar/fabric_teddy.jpg"),
  fabric_tweed: require("../../../../assets/avatar/fabric_tweed.jpg"),
  fabric_twill: require("../../../../assets/avatar/fabric_twill.jpg"),
  fabric_velvet: require("../../../../assets/avatar/fabric_velvet.jpg"),
  fabric_wool: require("../../../../assets/avatar/fabric_wool.jpg"),
};

const loaded = new Map<string, Promise<THREE.Texture | null>>();

/** How many avatars on screen are using each image, and those nobody is, longest unused first. */
const users = new Map<string, number>();
const idle = new Set<string>();
/** Unused images kept in case they are wanted again: about one more outfit. */
const KEEP_IDLE = 8;
/** A wardrobe has dozens of cloths; everybody has a skin and hair. */
const GARMENT_IMAGE = /^(cloth|fabric|shoe)_/;

function hold(names: readonly string[]): void {
  for (const name of names) {
    users.set(name, (users.get(name) ?? 0) + 1);
    idle.delete(name);
  }
}

function release(names: readonly string[]): void {
  for (const name of names) {
    const left = (users.get(name) ?? 1) - 1;
    users.set(name, left);
    if (left <= 0 && GARMENT_IMAGE.test(name)) idle.add(name);
  }
  for (const name of Array.from(idle).slice(0, Math.max(idle.size - KEEP_IDLE, 0))) {
    idle.delete(name);
    const image = loaded.get(name);
    loaded.delete(name);
    void image?.then((texture) => texture?.dispose());
  }
}

function load(name: string): Promise<THREE.Texture | null> {
  const known = loaded.get(name);
  if (known) return known;
  const source = HUMAN_TEXTURE_SOURCES[name];
  const result = new Promise<THREE.Texture | null>((resolve) => {
    if (source === undefined) return resolve(null);
    const url = Platform.OS === "web" ? Asset.fromModule(source).uri : (source as unknown as string);
    new THREE.TextureLoader().load(
      url,
      (texture) => {
        prepareTexture(name, texture);
        resolve(texture);
      },
      undefined,
      (error) => {
        console.warn(`[HumanAvatar] could not load ${name}:`, error);
        loaded.delete(name); // let the next avatar try again
        resolve(null);
      }
    );
  });
  loaded.set(name, result);
  return result;
}

/**
 * Null until the first set has settled, so an avatar appears finished rather
 * than changing skin in front of the user. Later changes (a new hairstyle)
 * keep what is showing until the new image is ready.
 */
export function useHumanTextures(names: readonly string[]): HumanTextures | null {
  const [textures, setTextures] = useState<HumanTextures | null>(null);
  const key = Array.from(new Set(names)).sort().join(" ");
  // What is on screen stays held until its replacement is.
  const shown = useRef<string[]>([]);
  useEffect(() => {
    let live = true;
    const wanted = key.split(" ").filter(Boolean);
    hold(wanted);
    void Promise.all(wanted.map(load)).then((all) => {
      if (!live) return;
      const next = new Map<string, THREE.Texture>();
      all.forEach((texture, i) => texture && next.set(wanted[i], texture));
      setTextures(next);
      const before = shown.current;
      shown.current = wanted;
      release(before);
    });
    return () => {
      live = false;
      if (shown.current !== wanted) release(wanted);
    };
  }, [key]);
  useEffect(() => () => {
    release(shown.current);
    shown.current = [];
  }, []);
  return textures;
}
