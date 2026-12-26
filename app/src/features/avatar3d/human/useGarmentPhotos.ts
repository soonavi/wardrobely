/** Loads and reads the photos of whatever is being worn. */
import { useEffect, useState } from "react";
import type * as THREE from "three";

import { acquireGarmentTexture, releaseGarmentTexture } from "../garmentTexture";
import { useThree } from "../r3f";
import type { PhotoAnalysis } from "./garmentPhoto";
import { readPhoto } from "./garmentPhotoGpu";

export type LoadedPhoto = { texture: THREE.Texture; analysis: PhotoAnalysis };
export type GarmentPhotos = ReadonlyMap<string, LoadedPhoto>;

const NONE: GarmentPhotos = new Map();

/** Photos appear in the map as they finish; one that fails never does. */
export function useGarmentPhotos(urls: readonly string[]): GarmentPhotos {
  const gl = useThree((s) => s.gl);
  const [photos, setPhotos] = useState<GarmentPhotos>(NONE);
  const key = Array.from(new Set(urls)).sort().join("\n");

  useEffect(() => {
    const wanted = key ? key.split("\n") : [];
    let live = true;
    // Forget photos no longer worn: their textures may now be evicted.
    setPhotos((prev) => {
      const kept = new Map(Array.from(prev).filter(([url]) => wanted.includes(url)));
      return kept.size === prev.size ? prev : kept;
    });
    for (const url of wanted) {
      void acquireGarmentTexture(url).then((loaded) => {
        if (!live || !loaded) return;
        const analysis = readPhoto(gl, loaded.texture, loaded.aspect);
        if (analysis) setPhotos((prev) => new Map(prev).set(url, { texture: loaded.texture, analysis }));
      });
    }
    return () => {
      live = false;
      for (const url of wanted) releaseGarmentTexture(url);
    };
  }, [gl, key]);

  return photos;
}
