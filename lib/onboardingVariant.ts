// Test A/B de l'onboarding : A = onboarding actuel (OnboardingFlow), B = quiz personnalisé (OnboardingQuizFlow).
// Le réglage se fait à chaud dans Firestore, document config/onboarding :
//   mode: "A" | "B" | "random"   — forcer une version, ou tirer au sort à la première ouverture
//   percentB: 0 à 100 (défaut 50) — en mode "random", part des nouveaux utilisateurs envoyés vers B
// La version est choisie une seule fois par installation, puis gardée sur l'appareil : changer le réglage
// ne touche que les personnes qui ouvrent l'app pour la première fois ensuite.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { doc, getDoc } from "firebase/firestore";
import { db } from "./firebase";
import { setOnboardingVariant } from "./analytics";

export type OnboardingVariant = "A" | "B";
type Assignment = "forced" | "random" | "default";

const KEY = "declic.onboardingVariant";
const TIMEOUT_MS = 2000; // sans réponse de Firestore dans ce délai : A, la version éprouvée

export async function resolveOnboardingVariant(): Promise<OnboardingVariant> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    if (saved === "A" || saved === "B") return saved;
  } catch {}

  let variant: OnboardingVariant = "A";
  let assignment: Assignment = "default";
  try {
    const snap = await Promise.race([
      getDoc(doc(db, "config", "onboarding")),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), TIMEOUT_MS)),
    ]);
    const cfg = snap.data() as { mode?: unknown; percentB?: unknown } | undefined;
    if (cfg?.mode === "A") assignment = "forced";
    else if (cfg?.mode === "B") { variant = "B"; assignment = "forced"; }
    else if (cfg?.mode === "random") {
      const pct = typeof cfg.percentB === "number" && cfg.percentB >= 0 && cfg.percentB <= 100 ? cfg.percentB : 50;
      variant = Math.random() * 100 < pct ? "B" : "A";
      assignment = "random";
    }
  } catch (e) {
    console.warn("config/onboarding illisible, onboarding A par défaut:", e);
  }

  try { await AsyncStorage.setItem(KEY, variant); } catch {}
  setOnboardingVariant(variant, assignment);
  return variant;
}
