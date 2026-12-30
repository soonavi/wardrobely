/** The quality tier this device has settled on, shared by every screen until the app restarts. */
import { useMemo, useRef, useSyncExternalStore } from "react";
import { Platform } from "react-native";

import { useFrame } from "../r3f";
import { createFrameWatch, guessQuality, lowerTier, QUALITY, type DeviceHints, type StudioQuality } from "./studioQuality";

function hints(): DeviceHints {
  if (Platform.OS !== "web") return { os: Platform.OS, version: parseInt(String(Platform.Version), 10) };
  const nav = (globalThis as { navigator?: { hardwareConcurrency?: number; deviceMemory?: number; maxTouchPoints?: number } }).navigator;
  return { os: "web", cores: nav?.hardwareConcurrency, memoryGb: nav?.deviceMemory, touch: (nav?.maxTouchPoints ?? 0) > 0 };
}

let current: StudioQuality | null = null;
const listeners = new Set<() => void>();

const read = (): StudioQuality => (current ??= guessQuality(hints()));

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStudioQuality(): StudioQuality {
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Props every avatar `<Canvas>` needs. The pixel ratio is for the web only: on
 * native, react-three-fiber sizes the drawing buffer to the screen itself, and
 * anything else ends up in a corner of it.
 */
export function useStudioCanvas(): { shadows: "soft"; dpr?: [number, number] } {
  const quality = useStudioQuality();
  return useMemo(
    () => (Platform.OS === "web" ? { shadows: "soft", dpr: [1, QUALITY[quality].maxPixelRatio] } : { shadows: "soft" }),
    [quality]
  );
}

let edits = 0;

/**
 * Call when the figure has just been refitted. The frames around it are slow
 * because the app was busy, on any phone, and must not cost it its shadows.
 */
export function restQualityWatch(): void {
  edits++;
}

/** Steps down a tier when the device cannot keep up. */
export function useQualityWatch(): void {
  const slow = useMemo(createFrameWatch, []);
  const seen = useRef(edits);
  useFrame((_state, delta) => {
    if (seen.current !== edits) {
      seen.current = edits;
      slow.rest();
      return;
    }
    if (!slow(delta) || read() === "low") return;
    current = lowerTier(read());
    for (const listener of Array.from(listeners)) listener();
  });
}
