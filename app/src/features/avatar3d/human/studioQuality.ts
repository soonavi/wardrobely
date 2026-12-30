/**
 * studioQuality — how much picture a device is asked for.
 *
 * Three tiers. The first guess comes from what little can be known before
 * drawing; after that the frame rate decides, and only ever downwards, so the
 * picture cannot flicker between two tiers. Shadows and sharpness go; light
 * and colour never change: a jacket must be the same green on every phone.
 * No React Native here: the headless preview runs this too.
 */
export type StudioQuality = "low" | "medium" | "high";

export type QualitySettings = {
  /** Most drawing-buffer pixels per layout point, on the web. */
  maxPixelRatio: number;
  /** Shadow map size in pixels, or 0 for no cast shadows. */
  shadowMap: number;
  /** Whether the overhead lamp casts too: a second pass over the figure, and the shade under and inside things. */
  overheadShadow: boolean;
  /** Face size of the reflected room. */
  environment: number;
};

export const QUALITY: Record<StudioQuality, QualitySettings> = {
  high: { maxPixelRatio: 2, shadowMap: 2048, overheadShadow: true, environment: 256 },
  medium: { maxPixelRatio: 2, shadowMap: 1024, overheadShadow: true, environment: 128 },
  low: { maxPixelRatio: 1.25, shadowMap: 0, overheadShadow: false, environment: 64 },
};

export type DeviceHints = { os: string; version?: number; cores?: number; memoryGb?: number; touch?: boolean };

/** A cautious first guess: starting too low costs a little beauty, too high costs the first seconds. */
export function guessQuality({ os, version = 0, cores, memoryGb, touch }: DeviceHints): StudioQuality {
  if (os === "ios") return version >= 16 ? "high" : "medium";
  if (os === "android") return version >= 29 ? "medium" : "low";
  if ((cores !== undefined && cores <= 2) || (memoryGb !== undefined && memoryGb <= 2)) return "low";
  return touch || (cores !== undefined && cores <= 4) ? "medium" : "high";
}

export function lowerTier(quality: StudioQuality): StudioQuality {
  return quality === "high" ? "medium" : "low";
}

const WINDOW_SECONDS = 1.5;
const WINDOW_FRAMES = 8;
const SLOW_FRAME = 1 / 27;
/** Loading, shader compiling and changing clothes are slow once; they are not the frame rate. */
const SETTLE_SECONDS = 2.5;
/** Longer than this is a pause (the app in the background), and counts as this much. */
const STALL = 0.3;

/**
 * Feed it every frame's length in seconds; it answers true when the device has
 * been too slow for two windows running, then waits before judging again.
 */
export function createFrameWatch(): ((delta: number) => boolean) & { rest: () => void } {
  let settle = SETTLE_SECONDS;
  let slowWindows = 0;
  let elapsed = 0;
  let frames: number[] = [];
  /** Whatever comes next is work being done, not the frame rate: start again after it. */
  const rest = () => {
    settle = SETTLE_SECONDS;
    slowWindows = elapsed = 0;
    frames = [];
  };
  return Object.assign((rawDelta: number) => {
    const delta = Math.min(rawDelta, STALL);
    if (settle > 0) {
      settle -= delta;
      return false;
    }
    frames.push(delta);
    elapsed += delta;
    if (elapsed < WINDOW_SECONDS || frames.length < WINDOW_FRAMES) return false;
    // The median, so that one hitch in a smooth second is not held against it.
    const median = frames.sort((a, b) => a - b)[frames.length >> 1];
    frames = [];
    elapsed = 0;
    slowWindows = median > SLOW_FRAME ? slowWindows + 1 : 0;
    if (slowWindows < 2) return false;
    slowWindows = 0;
    settle = SETTLE_SECONDS;
    return true;
  }, { rest });
}
