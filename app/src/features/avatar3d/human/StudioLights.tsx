/** The studio's lights as r3f elements. See studio.ts. */
import React from "react";

import { STUDIO } from "./studio";

export function StudioLights({ shadows = false }: { shadows?: boolean }) {
  const { hemisphere, key, fill, rim } = STUDIO;
  return (
    <>
      <hemisphereLight color={hemisphere.color} groundColor={hemisphere.groundColor} intensity={hemisphere.intensity} />
      <directionalLight
        position={key.position}
        color={key.color}
        intensity={key.intensity}
        castShadow={shadows}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-near={0.1}
        shadow-camera-far={8}
        shadow-camera-left={-0.9}
        shadow-camera-right={0.9}
        shadow-camera-top={1.9}
        shadow-camera-bottom={-0.1}
        shadow-bias={-0.0015}
      />
      <directionalLight position={fill.position} color={fill.color} intensity={fill.intensity} />
      <directionalLight position={rim.position} color={rim.color} intensity={rim.intensity} />
    </>
  );
}
