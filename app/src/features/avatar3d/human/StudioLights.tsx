/** The studio (see studio.ts) as something to mount in a `<Canvas {...useStudioCanvas()}>`. */
import { useLayoutEffect } from "react";

import { useThree } from "../r3f";
import { installStudio } from "./studioSet";
import { useQualityWatch, useStudioQuality } from "./useStudioQuality";

export function StudioLights({ background, paper = false }: { background: string; paper?: boolean }) {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const quality = useStudioQuality();
  useQualityWatch();
  // A layout effect, so that the first frame is already lit.
  useLayoutEffect(() => installStudio(gl, scene, { quality, background, paper }), [gl, scene, quality, background, paper]);
  return null;
}
