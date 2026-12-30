/**
 * HumanAvatar — the character, as an actual human body.
 *
 * Drop-in for `CharacterAvatar` (same `customization` / `equipped` / `animate`
 * props) and the component the 3D screens mount. It loads the bundled
 * `selv-human.glb`, hands it to `HumanRig`, and keeps the rig in step with the
 * character's look, body shape and outfit.
 *
 * If the asset fails to load or to parse, it renders the old primitive
 * avatar instead and reports why. A character made of capsules is a worse
 * avatar; a blank canvas is a broken screen.
 */
import React, { Suspense, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

import type { Customization } from "../../creator/customization";
import { CharacterAvatar } from "../CharacterAvatar";
import { flattenOuter } from "../garmentVisual";
import { GltfErrorBoundary } from "../gltf/GltfModel";
import { preloadGltf, useGltfScene } from "../gltf/gltfSource";
import { useFrame } from "../r3f";
import { HUMAN_AVATAR_SOURCE } from "./humanAsset";
import { applyHumanLook, buildHumanLook, type BodyMeasurements, type HumanEquipped } from "./humanLook";
import { wornFabricTextures } from "./fabricSurface";
import { texturesFor } from "./humanSurface";
import { applyIdle, stanceFor } from "./humanPose";
import { HumanRig } from "./humanRig";
import { resolveShapeWeights } from "./humanShape";
import { useGarmentPhotos } from "./useGarmentPhotos";
import { useHumanTextures } from "./useHumanTextures";
import { restQualityWatch } from "./useStudioQuality";

export interface HumanAvatarProps {
  customization: Customization;
  equipped?: HumanEquipped;
  /** Breathing and a slow weight shift. Default true. */
  animate?: boolean;
  /** Real height/weight from the profile, when the person has entered them. */
  measurements?: BodyMeasurements | null;
  /** Called once the mesh is on screen, with the stature it resolved to. */
  onReady?: (info: { statureCm: number }) => void;
  /** Called if the mesh could not be used and the primitive avatar took over. */
  onFallback?: (reason: unknown) => void;
}

/** Start fetching and parsing the avatar before a 3D screen mounts. */
export function preloadHumanAvatar(): void {
  try {
    preloadGltf(HUMAN_AVATAR_SOURCE);
  } catch {
    // Preloading is an optimisation; a failure here resurfaces on mount.
  }
}

function HumanMesh({ customization, equipped, animate = true, measurements, onReady }: HumanAvatarProps) {
  const gltf = useGltfScene(HUMAN_AVATAR_SOURCE);

  // One private copy of the scene per mounted avatar: drei caches a single
  // scene per asset, and this component rewrites geometry and materials.
  const rig = useMemo(() => {
    const scene = cloneSkinned(gltf.scene);
    const built = new HumanRig(scene);
    built.isolateMaterials();
    return built;
  }, [gltf.scene]);

  useEffect(() => () => rig.dispose(), [rig]);

  // Refitting the clothes takes longer than a slider takes to send its next
  // step: deferred, the steps in between are skipped instead of queueing up.
  const wanted = useMemo(
    () => buildHumanLook(customization, equipped, measurements),
    [customization, equipped, measurements]
  );
  const look = useDeferredValue(wanted);

  const photos = useGarmentPhotos(look.garments.flatMap((g) => g.photoUrl ?? []));

  const textures = useHumanTextures([...texturesFor(rig, look.surface, look.worn), ...wornFabricTextures(look)]);

  const readyRef = useRef(onReady);
  readyRef.current = onReady;

  // Layout effect: the look must be on the rig before the first frame draws,
  // or the avatar flashes the asset's neutral body in the base layer.
  useLayoutEffect(() => {
    restQualityWatch();
    const { missing, unknownTargets } = applyHumanLook(rig, look, photos, textures ?? undefined);
    if (__DEV__ && (missing.length || unknownTargets.length)) {
      console.warn("[HumanAvatar] asset is missing", { parts: missing, targets: unknownTargets });
    }
    readyRef.current?.({ statureCm: Math.round(rig.statureMetres * 1000) / 10 });
  }, [rig, look, photos, textures]);

  const stance = useMemo(() => stanceFor(look.worn, resolveShapeWeights(look.shape, rig.manifest)), [look, rig]);
  useFrame((state) => {
    applyIdle(rig, stance, state.clock.elapsedTime, animate ? 1 : 0);
  });

  return <primitive object={rig.root} visible={textures !== null} />;
}

export function HumanAvatar(props: HumanAvatarProps) {
  const [failed, setFailed] = useState(false);
  const onFallback = props.onFallback;

  if (failed) {
    // The primitive figure has one accessory slot.
    const { accessories, ...clothes } = props.equipped ?? {};
    const equipped = { ...flattenOuter(clothes), accessory: accessories?.[0] };
    return <CharacterAvatar customization={props.customization} equipped={equipped} animate={props.animate} />;
  }

  return (
    <GltfErrorBoundary
      onError={(error) => {
        console.warn("[HumanAvatar] falling back to the primitive avatar:", error);
        setFailed(true);
        onFallback?.(error);
      }}
    >
      <Suspense fallback={null}>
        <HumanMesh {...props} />
      </Suspense>
    </GltfErrorBoundary>
  );
}

export default HumanAvatar;
