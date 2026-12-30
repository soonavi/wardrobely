import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Slider from "@react-native-community/slider";
import { HumanStage, type StageFraming } from "../avatar3d/human/HumanStage";
import {
  ACCESSORIES,
  BODY_TYPES,
  EYEBROW_STYLES,
  EYE_COLORS,
  EYE_SHAPES,
  FACIAL_HAIR_STYLES,
  FACE_SHAPES,
  HAIR_COLORS,
  HAIR_STYLES,
  SKIN_TONES,
  DEFAULT_CUSTOMIZATION,
  bodyAdjustForType,
  mergeCustomization,
  type BodyAdjust,
  type BodyType,
  type ChipOption,
  type Customization,
  type EyeShape,
  type EyebrowStyle,
  type FaceShape,
  type FacialHairStyle,
  type SwatchOption,
} from "./customization";
import {
  FACE_SLIDERS,
  STARTING_FACES,
  sameFace,
  setFaceSlider,
  type FaceGroup,
} from "./faceFeatures";
import { STARTING_FACE_IMAGES } from "./startingFaceImages";
import { getMyAvatar, saveCustomization } from "../../lib/api/avatars";
import { updateProfile } from "../../lib/api/profiles";
import { useAuthStore } from "../../lib/stores/useAuthStore";
import { Wordmark } from "../../components/Wordmark";
import { colors, fonts, radius, spacing, type } from "../../lib/theme";

type CategoryId =
  | "body"
  | "skin"
  | "face"
  | "eyes"
  | "brows"
  | "nose"
  | "mouth"
  | "hair"
  | "facialHair"
  | "extras";

const CATEGORIES: { id: CategoryId; label: string }[] = [
  { id: "body", label: "Body" },
  { id: "skin", label: "Skin" },
  { id: "face", label: "Face" },
  { id: "eyes", label: "Eyes" },
  { id: "brows", label: "Brows" },
  { id: "nose", label: "Nose" },
  { id: "mouth", label: "Mouth" },
  { id: "hair", label: "Hair" },
  { id: "facialHair", label: "Facial hair" },
  { id: "extras", label: "Extras" },
];

/** Where the live preview looks while each tab is open. */
const STAGE_FRAMING: Record<CategoryId, StageFraming> = {
  body: "full",
  skin: "bust",
  face: "face",
  eyes: "face",
  brows: "face",
  nose: "face",
  mouth: "face",
  hair: "bust",
  facialHair: "face",
  extras: "face",
};

/** Styles that hang over the face: tied back, in the preview only, while you shape it. */
const TIE_BACK = new Set(["sidePart", "bob", "longStraight", "wavy", "curly", "braids"]);

const BODY_SLIDERS: {
  key: keyof BodyAdjust;
  label: string;
  low: string;
  high: string;
  min: number;
  max: number;
}[] = [
  { key: "frame", label: "Frame", low: "Feminine", high: "Masculine", min: -1, max: 1 },
  { key: "height", label: "Height", low: "Shorter", high: "Taller", min: -2, max: 2 },
  { key: "volume", label: "Build", low: "Slimmer", high: "Fuller", min: -1, max: 2.5 },
  { key: "chest", label: "Chest", low: "Smaller", high: "Fuller", min: -1, max: 1.5 },
  { key: "waist", label: "Waist", low: "Narrower", high: "Wider", min: -1, max: 1.5 },
  { key: "hip", label: "Hips", low: "Narrower", high: "Wider", min: -1, max: 1.5 },
  { key: "shoulders", label: "Shoulders", low: "Narrower", high: "Broader", min: -1, max: 1 },
  { key: "muscle", label: "Tone", low: "Softer", high: "More defined", min: -1, max: 1 },
];

export interface CharacterCreatorScreenProps {
  /**
   * True when this screen is embedded as the onboarding step (see
   * app/onboarding.tsx). On Save it replaces the whole stack into the
   * tabs instead of navigating back, since there's nothing to go back
   * to yet. The root layout's auth gate (app/_layout.tsx) keys off
   * `profile.build`, which Save always keeps in sync with the chosen
   * body type — that's what actually lets onboarding users through.
   */
  onboarding?: boolean;
}

/** Generic row of tappable color swatches. */
function SwatchRow({
  options,
  selected,
  onSelect,
}: {
  options: SwatchOption[];
  selected: string;
  onSelect: (hex: string) => void;
}) {
  return (
    <View style={styles.swatchRow}>
      {options.map((opt) => {
        const active = opt.hex.toLowerCase() === selected.toLowerCase();
        return (
          <Pressable
            key={opt.id}
            onPress={() => onSelect(opt.hex)}
            accessibilityRole="button"
            accessibilityLabel={opt.label}
            accessibilityState={{ selected: active }}
            style={[
              styles.swatch,
              { backgroundColor: opt.hex },
              active && styles.swatchActive,
            ]}
          />
        );
      })}
    </View>
  );
}

/** Generic row of tappable option chips (single-select). */
function ChipRow({
  options,
  selected,
  onSelect,
}: {
  options: { id: string; label: string }[];
  selected: string;
  onSelect: (id: string) => void;
}) {
  return (
    <View style={styles.chipRow}>
      {options.map((opt) => {
        const active = opt.id === selected;
        return (
          <Pressable
            key={opt.id}
            onPress={() => onSelect(opt.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            style={[styles.chip, active && styles.chipActive]}
          >
            <Text style={[styles.chipText, active && styles.chipTextActive]}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function SliderRow({
  label,
  low,
  high,
  min,
  max,
  value,
  onChange,
  locked = false,
  accessibilityLabel = label,
}: {
  label: string;
  low: string;
  high: string;
  min: number;
  max: number;
  value: number;
  onChange: (v: number) => void;
  locked?: boolean;
  accessibilityLabel?: string;
}) {
  return (
    <View style={[styles.sliderRow, locked && styles.sliderRowLocked]}>
      <View style={styles.sliderHeader}>
        <Text style={styles.sliderLabel}>{label}</Text>
        <Text style={styles.sliderEnds}>
          {low} · {high}
        </Text>
      </View>
      <Slider
        minimumValue={min}
        maximumValue={max}
        step={0.05}
        value={value}
        disabled={locked}
        onValueChange={onChange}
        minimumTrackTintColor={colors.accent}
        maximumTrackTintColor={colors.border}
        thumbTintColor={colors.accent}
        accessibilityLabel={accessibilityLabel}
      />
    </View>
  );
}

const VIEWS = [
  { label: "Front", angle: 0 },
  { label: "Angle", angle: -0.7 },
  { label: "Side", angle: -Math.PI / 2 },
];

/**
 * The character creator: a live 3D preview that stays pinned with the
 * category tabs while you scroll, and the selected category's options below. Replaces the old
 * photo-upload / measurement-only avatar flow — see customization.ts for
 * the full data model this screen edits.
 */
export function CharacterCreatorScreen({ onboarding = false }: CharacterCreatorScreenProps) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const session = useAuthStore((s) => s.session);
  const setProfile = useAuthStore((s) => s.setProfile);
  const profile = useAuthStore((s) => s.profile);
  const userId = session?.user.id;

  const [customization, setCustomization] = useState<Customization>(DEFAULT_CUSTOMIZATION);
  const [turnTo, setTurnTo] = useState<{ angle: number }>();
  const [activeCategory, setActiveCategory] = useState<CategoryId>("body");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  /**
   * Bumped on every load so a response that lands after unmount — or after a
   * Retry already superseded it — is discarded instead of setting state.
   */
  const loadIdRef = useRef(0);

  const loadAvatar = useCallback(async () => {
    const loadId = ++loadIdRef.current;
    setLoading(true);
    setLoadError(null);

    const { data, error: fetchError } = await getMyAvatar();
    if (loadId !== loadIdRef.current) return;

    if (fetchError) {
      // Do NOT fall through to DEFAULT_CUSTOMIZATION here. Save upserts
      // exactly what this screen is holding (saveCustomization writes the
      // whole `customization` column), so presenting defaults after a failed
      // read would let one tap overwrite a character we merely failed to
      // fetch. The loadError branch in render replaces the editor with a
      // Retry, which is what actually keeps Save out of reach.
      setLoadError(fetchError);
    } else if (data?.customization) {
      setCustomization(mergeCustomization(data.customization as Partial<Customization>));
    }
    // A *successful* query with no row — or a row predating the creator,
    // whose `customization` defaults to `{}` — is a genuine new-user state
    // (this screen is also the onboarding step), so defaults are correct and
    // Save must stay available there.

    setLoading(false);
  }, []);

  // Load any previously-saved customization on mount, and again on Retry.
  useEffect(() => {
    loadAvatar();
    return () => {
      // Bumping the generation counter is what cancels an in-flight
      // loadAvatar(): it re-reads loadIdRef.current after its await and bails
      // when the value moved (see the guard above). Mutating the LIVE ref on
      // the way out is therefore the entire point of this cleanup.
      //
      // react-hooks/exhaustive-deps warns here because a ref read in cleanup
      // is usually a stale-DOM-node bug, and its stock remedy — copy
      // loadIdRef.current into a local inside the effect and use the copy —
      // would increment a snapshot instead of the ref the running load is
      // watching, silently disabling the cancellation. The warning does not
      // apply to a generation counter, so it is suppressed rather than
      // "fixed".
      // eslint-disable-next-line react-hooks/exhaustive-deps
      loadIdRef.current++;
    };
  }, [loadAvatar]);

  function update(patch: Partial<Customization>) {
    setCustomization((prev) => ({ ...prev, ...patch }));
  }

  function setBody(key: keyof BodyAdjust, value: number) {
    setCustomization((prev) => ({ ...prev, body: { ...prev.body, [key]: value } }));
  }

  // Real height and weight, once entered in the profile, drive the avatar's
  // size; the two sliders they replace are shown locked rather than hidden so
  // it is clear why they stopped responding.
  const measurements = useMemo(
    () => ({ heightCm: profile?.height_cm ?? null, weightKg: profile?.weight_kg ?? null }),
    [profile?.height_cm, profile?.weight_kg]
  );
  const usingMeasurements = !!(profile?.height_cm && profile?.weight_kg);

  function toggleAccessory(id: string) {
    if (id === "none") {
      update({ accessories: [] });
      return;
    }
    setCustomization((prev) => ({
      ...prev,
      accessories: prev.accessories.includes(id)
        ? prev.accessories.filter((a) => a !== id)
        : [...prev.accessories, id],
    }));
  }

  async function handleSave() {
    if (!userId || saving) return;

    setSaving(true);
    setSaveError(null);

    const { error: upsertError } = await saveCustomization(customization);
    if (upsertError) {
      setSaving(false);
      setSaveError(upsertError);
      return;
    }

    // Keep profile.build in sync with the chosen body type — this is the
    // field the root layout's auth gate checks, so saving here is what
    // actually completes onboarding for new users.
    const { data: profileData, error: profileError } = await updateProfile(userId, {
      build: customization.bodyType,
    });

    setSaving(false);

    if (profileError) {
      setSaveError(profileError);
      return;
    }

    if (profileData) {
      setProfile(profileData);
    }

    if (onboarding) {
      router.replace("/(tabs)/wardrobe");
    } else {
      router.back();
    }
  }

  const bodyTypeChips: ChipOption[] = useMemo(
    () => BODY_TYPES.map((b) => ({ id: b.id, label: b.label })),
    []
  );

  const shapingFace = ["face", "eyes", "brows", "nose", "mouth"].includes(activeCategory);
  const tiedBack = shapingFace && TIE_BACK.has(customization.hairStyle);
  const shown = useMemo(
    () => (tiedBack ? { ...customization, hairStyle: "ponytail" } : customization),
    [customization, tiedBack]
  );

  /** The sliders of one part of the face, and a way back to where they started. */
  function renderFaceSliders(group: FaceGroup) {
    const defs = FACE_SLIDERS.filter((s) => s.group === group);
    const moved = defs.some((s) => customization.face.sliders[s.key]);
    return (
      <>
        {defs.map((s) => (
          <SliderRow
            key={s.key}
            label={s.label}
            low={s.low}
            high={s.high}
            min={-1}
            max={1}
            value={customization.face.sliders[s.key] ?? 0}
            onChange={(v) => setCustomization((prev) => ({ ...prev, face: setFaceSlider(prev.face, s.key, v) }))}
            accessibilityLabel={group === "face" ? s.label : `${group} ${s.label}`}
          />
        ))}
        {moved && (
          <Pressable
            onPress={() =>
              setCustomization((prev) => ({
                ...prev,
                face: defs.reduce((face, s) => setFaceSlider(face, s.key, 0), prev.face),
              }))
            }
            accessibilityRole="button"
            style={styles.resetButton}
          >
            <Text style={styles.resetText}>Reset these</Text>
          </Pressable>
        )}
      </>
    );
  }

  function renderCategory() {
    switch (activeCategory) {
      case "body":
        return (
          <View>
            <Text style={styles.sliderGroupLabel}>Start from a build</Text>
            <ChipRow
              options={bodyTypeChips}
              selected={customization.bodyType}
              onSelect={(id) =>
                update({
                  bodyType: id as BodyType,
                  // A preset moves the build sliders; your frame and height stay yours.
                  body: bodyAdjustForType(id as BodyType, customization.body),
                })
              }
            />
            <Text style={styles.sliderGroupLabel}>Then make it yours</Text>
            {BODY_SLIDERS.map((def) => {
              const locked = usingMeasurements && (def.key === "height" || def.key === "volume");
              return (
                <SliderRow
                  key={def.key}
                  label={def.label}
                  low={def.low}
                  high={def.high}
                  min={def.min}
                  max={def.max}
                  value={customization.body[def.key]}
                  onChange={(v) => setBody(def.key, v)}
                  locked={locked}
                />
              );
            })}
            {usingMeasurements && (
              <Text style={styles.sliderNote}>
                Height and build follow the measurements in your profile
                {profile?.height_cm ? ` (${Math.round(profile.height_cm)} cm` : " ("}
                {profile?.weight_kg ? `, ${Math.round(profile.weight_kg)} kg)` : ")"}. Change them there.
              </Text>
            )}
          </View>
        );
      case "skin":
        return (
          <SwatchRow
            options={SKIN_TONES}
            selected={customization.skinTone}
            onSelect={(hex) => update({ skinTone: hex })}
          />
        );
      case "face":
        return (
          <>
            <Text style={styles.sectionLabel}>Start from the closest face</Text>
            <View style={styles.faceRow}>
              {STARTING_FACES.map((f) => {
                const active = sameFace(customization.face, f.face);
                return (
                  <Pressable
                    key={f.id}
                    onPress={() => update({ face: { blend: [...f.face.blend], sliders: { ...f.face.sliders } } })}
                    accessibilityRole="button"
                    accessibilityLabel={`Face ${f.id}`}
                    accessibilityState={{ selected: active }}
                    style={[styles.faceTile, active && styles.faceTileActive]}
                  >
                    <Image source={STARTING_FACE_IMAGES[f.id]} style={styles.faceImage} />
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.sliderNote}>Picking one replaces your face, eye, brow, nose and mouth sliders.</Text>
            <Text style={[styles.sectionLabel, styles.sectionGap]}>Outline</Text>
            <ChipRow
              options={FACE_SHAPES}
              selected={customization.faceShape}
              onSelect={(id) => update({ faceShape: id as FaceShape })}
            />
            <Text style={[styles.sectionLabel, styles.sectionGap]}>Then make it yours</Text>
            {renderFaceSliders("face")}
          </>
        );
      case "nose":
      case "mouth":
        return renderFaceSliders(activeCategory);
      case "eyes":
        return (
          <>
            <Text style={styles.sectionLabel}>Shape</Text>
            <ChipRow
              options={EYE_SHAPES}
              selected={customization.eyeShape}
              onSelect={(id) => update({ eyeShape: id as EyeShape })}
            />
            <Text style={styles.sectionLabel}>Color</Text>
            <SwatchRow
              options={EYE_COLORS}
              selected={customization.eyeColor}
              onSelect={(hex) => update({ eyeColor: hex })}
            />
            {renderFaceSliders("eyes")}
          </>
        );
      case "brows":
        return (
          <>
            <Text style={styles.sectionLabel}>Style</Text>
            <ChipRow
              options={EYEBROW_STYLES}
              selected={customization.eyebrows}
              onSelect={(id) => update({ eyebrows: id as EyebrowStyle })}
            />
            <Text style={styles.sectionLabel}>Color</Text>
            <SwatchRow
              options={HAIR_COLORS}
              selected={customization.eyebrowColor}
              onSelect={(hex) => update({ eyebrowColor: hex })}
            />
            {renderFaceSliders("brows")}
          </>
        );
      case "hair":
        return (
          <>
            <Text style={styles.sectionLabel}>Style</Text>
            <ChipRow
              options={HAIR_STYLES}
              selected={customization.hairStyle}
              onSelect={(id) => update({ hairStyle: id })}
            />
            <Text style={styles.sectionLabel}>Color</Text>
            <SwatchRow
              options={HAIR_COLORS}
              selected={customization.hairColor}
              onSelect={(hex) => update({ hairColor: hex })}
            />
          </>
        );
      case "facialHair":
        return (
          <>
            <Text style={styles.sectionLabel}>Style</Text>
            <ChipRow
              options={FACIAL_HAIR_STYLES}
              selected={customization.facialHair}
              onSelect={(id) => update({ facialHair: id as FacialHairStyle })}
            />
            <Text style={styles.sectionLabel}>Color</Text>
            <SwatchRow
              options={HAIR_COLORS}
              selected={customization.facialHairColor}
              onSelect={(hex) => update({ facialHairColor: hex })}
            />
          </>
        );
      case "extras":
        return (
          <View style={styles.chipRow}>
            {ACCESSORIES.map((opt) => {
              const active =
                opt.id === "none"
                  ? customization.accessories.length === 0
                  : customization.accessories.includes(opt.id);
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => toggleAccessory(opt.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={[styles.chip, active && styles.chipActive]}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        );
      default:
        return null;
    }
  }

  if (loading) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }

  // The editor (and with it Save) stays off-screen until a load succeeds —
  // see loadAvatar above for why a failed read must not reach Save.
  if (loadError) {
    return (
      <View style={[styles.loadingContainer, styles.errorFill]}>
        <Text style={styles.errorTitle}>Couldn&apos;t load your character</Text>
        <Text style={styles.errorMessage} numberOfLines={4}>
          {loadError}
        </Text>
        <Pressable style={styles.retryButton} onPress={loadAvatar} accessibilityRole="button">
          <Text style={styles.retryButtonText}>Retry</Text>
        </Pressable>
        {!onboarding && (
          <Pressable
            onPress={() => router.back()}
            style={styles.errorBackButton}
            accessibilityRole="button"
          >
            <Text style={styles.backButtonText}>← Back</Text>
          </Pressable>
        )}
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <ScrollView
        style={{ marginTop: insets.top }}
        contentContainerStyle={styles.content}
        // The preview and tabs: a slider you cannot see working is no use.
        stickyHeaderIndices={[3]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.headerRow}>
          {!onboarding ? (
            <Pressable onPress={() => router.back()} style={styles.backButton} accessibilityRole="button">
              <Text style={styles.backButtonText}>← Back</Text>
            </Pressable>
          ) : (
            <View style={styles.brandRow}>
              <Wordmark size={24} />
            </View>
          )}
        </View>

        <Text style={styles.title}>Design your Selv</Text>
        <Text style={styles.subtitle}>
          Customize your character — skin, face, hair, and more. This is how
          you&apos;ll show up in try-on, no photo required.
        </Text>

        <View style={styles.pinned}>
        <View style={styles.previewWrap}>
          <HumanStage
            customization={shown}
            measurements={measurements}
            framing={STAGE_FRAMING[activeCategory]}
            turnTo={turnTo}
            style={styles.stage}
          />
          <View style={styles.viewRow}>
            {VIEWS.map((v) => (
              <Pressable
                key={v.label}
                onPress={() => setTurnTo({ angle: v.angle })}
                accessibilityRole="button"
                accessibilityLabel={`${v.label} view`}
                style={styles.viewButton}
              >
                <Text style={styles.viewText}>{v.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabsRow}
        >
          {CATEGORIES.map((cat) => {
            const active = cat.id === activeCategory;
            return (
              <Pressable
                key={cat.id}
                onPress={() => setActiveCategory(cat.id)}
                style={[styles.tab, active && styles.tabActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>
                  {cat.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
        </View>

        <View style={styles.optionsCard}>
          {tiedBack && <Text style={styles.tiedNote}>Your hair is tied back here so you can see your face.</Text>}
          {renderCategory()}
        </View>

        {saveError && <Text style={styles.errorText}>{saveError}</Text>}

        <Pressable
          style={[styles.saveButton, saving && styles.saveButtonDisabled]}
          onPress={handleSave}
          disabled={saving}
          accessibilityRole="button"
        >
          {saving ? (
            <ActivityIndicator color={colors.ink} />
          ) : (
            <Text style={styles.saveButtonText}>
              {onboarding ? "Save & continue" : "Save"}
            </Text>
          )}
        </Pressable>
      </ScrollView>
    </View>
  );
}

export default CharacterCreatorScreen;

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bg,
  },
  content: {
    padding: spacing.lg,
    paddingBottom: 48,
  },
  headerRow: {
    minHeight: 28,
    justifyContent: "center",
    marginBottom: spacing.sm,
  },
  brandRow: {
    alignItems: "center",
  },
  backButton: {
    alignSelf: "flex-start",
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  backButtonText: {
    color: colors.accent,
    fontFamily: fonts.medium,
    fontSize: 15,
  },
  title: {
    ...type.title,
    fontSize: 26,
    textAlign: "center",
    marginBottom: spacing.xs,
  },
  subtitle: {
    ...type.subtle,
    textAlign: "center",
    marginBottom: spacing.md,
    paddingHorizontal: spacing.md,
  },
  previewWrap: {
    backgroundColor: colors.bg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
    marginBottom: spacing.md,
  },
  stage: {
    height: 320,
    width: "100%",
  },
  pinned: {
    backgroundColor: colors.bg,
    zIndex: 1,
  },
  viewRow: {
    position: "absolute",
    bottom: spacing.sm,
    alignSelf: "center",
    flexDirection: "row",
    gap: 6,
  },
  viewButton: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  viewText: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: colors.muted,
  },
  faceRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  faceTile: {
    width: "23%",
    aspectRatio: 0.9,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.border,
    overflow: "hidden",
  },
  faceTileActive: {
    borderColor: colors.accent,
  },
  faceImage: {
    width: "100%",
    height: "100%",
  },
  sectionGap: {
    marginTop: spacing.md,
  },
  resetButton: {
    alignSelf: "flex-start",
    paddingVertical: spacing.sm,
  },
  resetText: {
    fontFamily: fonts.medium,
    fontSize: 14,
    color: colors.accent,
  },
  sliderGroupLabel: {
    fontFamily: fonts.displayMed,
    fontSize: 13,
    color: colors.muted,
    marginTop: spacing.sm,
    marginBottom: spacing.xs,
  },
  sliderRow: {
    marginTop: spacing.sm,
  },
  sliderRowLocked: {
    opacity: 0.4,
  },
  sliderHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
  },
  sliderLabel: {
    fontFamily: fonts.displayMed,
    fontSize: 15,
    color: colors.ink,
  },
  sliderEnds: {
    fontFamily: fonts.body,
    fontSize: 12,
    color: colors.faint,
  },
  sliderNote: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.muted,
    marginTop: spacing.md,
  },
  tiedNote: {
    fontFamily: fonts.body,
    fontSize: 13,
    color: colors.muted,
    marginBottom: spacing.sm,
  },
  tabsRow: {
    gap: spacing.xs,
    paddingBottom: spacing.sm,
  },
  tab: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceAlt,
    marginRight: 8,
  },
  tabActive: {
    backgroundColor: colors.accent,
  },
  tabText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.muted,
  },
  tabTextActive: {
    color: colors.onInk,
  },
  optionsCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    marginTop: spacing.xs,
    marginBottom: spacing.md,
    minHeight: 140,
  },
  sectionLabel: {
    ...type.label,
    marginBottom: spacing.sm,
  },
  swatchRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    marginBottom: spacing.sm,
  },
  swatch: {
    width: 40,
    height: 40,
    borderRadius: radius.pill,
    borderWidth: 2,
    borderColor: colors.border,
  },
  swatchActive: {
    borderColor: colors.accent,
    borderWidth: 3,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceAlt,
    borderWidth: 1,
    borderColor: "transparent",
  },
  chipActive: {
    backgroundColor: colors.accentSoft,
    borderColor: colors.accent,
  },
  chipText: {
    fontSize: 13,
    fontWeight: "600",
    color: colors.muted,
  },
  chipTextActive: {
    color: colors.accent,
  },
  errorText: {
    color: colors.danger,
    textAlign: "center",
    marginBottom: spacing.sm,
  },
  errorFill: {
    paddingHorizontal: spacing.xl,
  },
  errorTitle: {
    ...type.title,
    fontSize: 20,
    textAlign: "center",
    marginBottom: spacing.xs,
  },
  errorMessage: {
    ...type.subtle,
    textAlign: "center",
    marginBottom: spacing.md,
  },
  retryButton: {
    backgroundColor: colors.acid,
    paddingVertical: 14,
    paddingHorizontal: 32,
    borderRadius: radius.md,
    alignItems: "center",
  },
  retryButtonText: {
    color: colors.ink,
    fontSize: 15,
    fontWeight: "700",
  },
  errorBackButton: {
    marginTop: spacing.md,
    paddingVertical: 6,
    paddingHorizontal: 4,
  },
  saveButton: {
    backgroundColor: colors.acid,
    paddingVertical: 16,
    borderRadius: radius.md,
    alignItems: "center",
    marginTop: spacing.xs,
  },
  saveButtonDisabled: {
    opacity: 0.6,
  },
  saveButtonText: {
    color: colors.ink,
    fontSize: 16,
    fontWeight: "700",
  },
});
