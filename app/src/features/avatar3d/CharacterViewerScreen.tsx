import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Canvas, useFrame, useThree } from "./r3f";
import * as THREE from "three";
import { useFocusEffect, useRouter } from "expo-router";
import { HumanAvatar } from "./human/HumanAvatar";
import { StudioLights } from "./human/StudioLights";
import { useStudioCanvas } from "./human/useStudioQuality";
import { useAuthStore } from "../../lib/stores/useAuthStore";
import { getMyAvatar } from "../../lib/api/avatars";
import { mergeCustomization, type Customization } from "../creator/customization";
import { colors, fonts, radius, spacing, type } from "../../lib/theme";

/**
 * ============================================================================
 * CharacterViewerScreen — the branded "view your 3D character" screen.
 *
 * Loads the signed-in user's `customization` (features/creator/customization
 * .ts) via getMyAvatar, then renders it with <CharacterAvatar> inside a lit,
 * drag-to-rotate / pinch-to-zoom R3F scene.
 *
 * Light, shadows, reflections, floor and colour all come from human/studio.ts,
 * the same as the creator and try-on.
 *
 * There's no GLB to fetch here (CharacterAvatar is pure procedural geometry,
 * built synchronously), so this screen has no loading-model/error-boundary/
 * retry machinery for the 3D content itself — only for the network fetch of
 * the user's customization row. The gltf/ module carries that machinery for
 * the day a real rig arrives.
 * ============================================================================
 */

// ---------------------------------------------------------------------------
// Scene scale. CharacterAvatar's internal proportions are fixed constants
// (see its HEAD_RADIUS/HIP_Y/etc) that put the character at roughly 1.55-1.65
// world units tall with feet at y~0 — TARGET_HEIGHT_UNITS below is just a
// calibration reference for the camera/ground/shadow framing, matching
// AvatarSpikeScreen's own normalized avatar height so the "studio" feel is
// consistent across both screens.
// ---------------------------------------------------------------------------
const TARGET_HEIGHT_UNITS = 1.7;
// Full-screen canvas with a title over the top and a button over the bottom:
// leave room for both, and for a tall character.
const CAMERA_BASE_DISTANCE = TARGET_HEIGHT_UNITS * 2.6;
const CAMERA_START_Y = TARGET_HEIGHT_UNITS * 0.62;
const CAMERA_TARGET_Y = TARGET_HEIGHT_UNITS * 0.5;

const IDLE_ROTATE_SPEED = 0.15; // radians/sec, paused while dragging

const ROTATE_SPEED = 0.012; // radians per pixel of horizontal drag
const MIN_ZOOM = 0.6;
const MAX_ZOOM = 2.4;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function RotatingGroup({
  rotationRef,
  isDraggingRef,
  children,
}: {
  rotationRef: React.RefObject<number>;
  isDraggingRef: React.RefObject<boolean>;
  children: React.ReactNode;
}) {
  const ref = useRef<THREE.Group>(null);

  useFrame((_state, delta) => {
    if (!isDraggingRef.current) {
      rotationRef.current += IDLE_ROTATE_SPEED * delta;
    }
    if (ref.current) {
      ref.current.rotation.y = rotationRef.current;
    }
  });

  return <group ref={ref}>{children}</group>;
}

/** Pinch-zoom by dollying the camera along its original line of sight, always looking at roughly chest height. */
function CameraRig({ zoomRef }: { zoomRef: React.RefObject<number> }) {
  const { camera } = useThree();
  const directionRef = useRef(new THREE.Vector3(0, 0, 1));

  useEffect(() => {
    directionRef.current.copy(camera.position).normalize();
  }, [camera]);

  useFrame(() => {
    const distance = CAMERA_BASE_DISTANCE / zoomRef.current;
    camera.position.copy(directionRef.current).multiplyScalar(distance);
    camera.lookAt(0, CAMERA_TARGET_Y, 0);
  });

  return null;
}

/** Loads the signed-in user's saved customization. Distinguishes "no row yet" / "row but never used the creator" from a real fetch error, since each needs a different fallback UI. */
function useMyCustomization() {
  const [customization, setCustomization] = useState<Customization | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasCustomization, setHasCustomization] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);

    const { data, error: fetchError } = await getMyAvatar();

    setLoading(false);

    if (fetchError) {
      setError(fetchError);
      return;
    }

    // `customization` defaults to `{}` at the DB level (see database.types.ts)
    // for avatar rows created before the character creator existed (or never
    // touched by it) — only treat this as "has a character" when it actually
    // carries at least one saved field.
    const raw = data?.customization;
    const populated = !!raw && Object.keys(raw).length > 0;
    setHasCustomization(populated);
    setCustomization(populated ? mergeCustomization(raw as Partial<Customization>) : null);
  }, []);

  // Reload whenever the screen regains focus, not just on mount: this screen
  // stays mounted behind the character creator, and coming back from "Edit
  // your character" has to show the character that was just saved.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  return { customization, hasCustomization, loading, error, reload: load };
}

export function CharacterViewerScreen() {
  const profile = useAuthStore((st) => st.profile);
  const measurements = useMemo(
    () => ({ heightCm: profile?.height_cm ?? null, weightKg: profile?.weight_kg ?? null }),
    [profile?.height_cm, profile?.weight_kg]
  );
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { customization, hasCustomization, loading, error, reload } = useMyCustomization();

  const studioCanvas = useStudioCanvas();
  const rotationRef = useRef(0);
  const zoomRef = useRef(1);
  const pinchStartZoomRef = useRef(1);
  const isDraggingRef = useRef(false);

  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .onBegin(() => {
          isDraggingRef.current = true;
        })
        .onChange((event) => {
          rotationRef.current += event.changeX * ROTATE_SPEED;
        })
        .onFinalize(() => {
          isDraggingRef.current = false;
        })
        .runOnJS(true),
    []
  );

  const pinchGesture = useMemo(
    () =>
      Gesture.Pinch()
        .onStart(() => {
          pinchStartZoomRef.current = zoomRef.current;
        })
        .onChange((event) => {
          zoomRef.current = clamp(pinchStartZoomRef.current * event.scale, MIN_ZOOM, MAX_ZOOM);
        })
        .runOnJS(true),
    []
  );

  const composedGesture = useMemo(
    () => Gesture.Simultaneous(panGesture, pinchGesture),
    [panGesture, pinchGesture]
  );

  // --- Resolved-before-3D states ---------------------------------------

  if (loading) {
    return (
      <View style={[styles.root, styles.centerFill]}>
        <ActivityIndicator size="large" color={colors.accent} />
        <Text style={styles.overlayText}>Loading your character…</Text>
      </View>
    );
  }

  if (error) {
    return (
      <View style={[styles.root, styles.centerFill]}>
        <Text style={styles.errorTitle}>Couldn&apos;t load your character</Text>
        <Text style={styles.errorMessage} numberOfLines={4}>
          {error}
        </Text>
        <Pressable style={styles.primaryButton} onPress={reload} accessibilityRole="button">
          <Text style={styles.primaryButtonText}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  if (!hasCustomization || !customization) {
    return (
      <View style={[styles.root, styles.centerFill]}>
        <Text style={styles.title}>No character yet</Text>
        <Text style={[styles.overlayText, styles.promptBody]}>
          Design your Selv in the character creator first — skin, hair, face, body, and
          more — then come back here to see it in 3D.
        </Text>
        <Pressable
          style={styles.primaryButton}
          onPress={() => router.push("/create-avatar")}
          accessibilityRole="button"
        >
          <Text style={styles.primaryButtonText}>Open character creator</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <GestureDetector gesture={composedGesture}>
        <View style={styles.canvasWrap}>
          <Canvas
            style={styles.canvas}
            camera={{
              position: [0, CAMERA_START_Y, CAMERA_BASE_DISTANCE],
              fov: 30,
              near: 0.05,
              far: 50,
            }}
            gl={{ antialias: true }}
            {...studioCanvas}
          >
            <StudioLights background={colors.bg} paper />

            <RotatingGroup rotationRef={rotationRef} isDraggingRef={isDraggingRef}>
              <HumanAvatar customization={customization} measurements={measurements} />
            </RotatingGroup>

            <CameraRig zoomRef={zoomRef} />
          </Canvas>
        </View>
      </GestureDetector>

      <View style={[styles.legend, { top: insets.top + spacing.sm }]} pointerEvents="box-none">
        <Pressable onPress={() => router.back()} style={styles.backButton} accessibilityRole="button">
          <Text style={styles.backButtonText}>← Back</Text>
        </Pressable>
        <View pointerEvents="none">
          <Text style={styles.legendTitle}>Your character</Text>
          <Text style={styles.legendNote}>Drag to rotate · pinch to zoom</Text>
        </View>
      </View>

      <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.md }]}>
        <Pressable
          style={styles.editButton}
          onPress={() => router.push("/create-avatar")}
          accessibilityRole="button"
        >
          <Text style={styles.editButtonText}>Edit your character →</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default CharacterViewerScreen;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  centerFill: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.xl,
  },
  canvasWrap: {
    flex: 1,
  },
  canvas: {
    flex: 1,
  },
  legend: {
    position: "absolute",
    left: spacing.md,
    right: spacing.md,
    alignItems: "flex-start",
    gap: spacing.xs,
  },
  backButton: {
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  backButtonText: {
    color: colors.accent,
    fontFamily: fonts.medium,
    fontSize: 15,
  },
  legendTitle: {
    fontFamily: type.title.fontFamily,
    fontSize: 20,
    fontWeight: "700",
    color: colors.ink,
  },
  legendNote: {
    fontSize: 12,
    color: colors.muted,
    marginTop: 2,
  },
  footer: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  editButton: {
    backgroundColor: colors.acid,
    paddingVertical: 14,
    borderRadius: radius.md,
    alignItems: "center",
  },
  editButtonText: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: "700",
  },
  title: {
    ...type.title,
    fontSize: 24,
    textAlign: "center",
    marginBottom: spacing.xs,
  },
  promptBody: {
    textAlign: "center",
    marginTop: spacing.sm,
    marginBottom: spacing.lg,
  },
  overlayText: {
    marginTop: spacing.sm,
    fontSize: 13,
    color: colors.muted,
  },
  errorTitle: {
    fontSize: 16,
    fontWeight: "700",
    color: colors.danger,
    marginBottom: 4,
    textAlign: "center",
  },
  errorMessage: {
    fontSize: 12,
    color: colors.muted,
    textAlign: "center",
    marginBottom: spacing.md,
  },
  primaryButton: {
    backgroundColor: colors.accent,
    paddingHorizontal: spacing.lg,
    paddingVertical: 12,
    borderRadius: radius.pill,
  },
  primaryButtonText: {
    color: "#FFFFFF",
    fontWeight: "700",
    fontSize: 14,
  },
});
