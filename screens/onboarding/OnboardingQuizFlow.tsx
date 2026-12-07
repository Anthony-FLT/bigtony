// OnboardingQuizFlow — onboarding B du test A/B (SPEC-onboarding-v3.md) : un quiz à une question par écran, coupé par des
// écrans d'encouragement, puis une première conversation guidée, un « plan personnalisé » construit avec les réponses, et l'offre.
// A1 accueil · A2 prénom · A3 bonjour · B objectif · C niveau · D coach · E centres d'intérêt · F rythme et engagement
// · G première conversation (WelcomeTalkScreen) · H1 préparation · H2 parcours prêt · H3 offre, puis l'accueil de l'app.
// L'onboarding A (OnboardingFlow) n'est pas modifié ; le choix entre A et B se fait dans App.tsx (lib/onboardingVariant.ts).
// Ce composant gère lui-même les marges de sécurité haut et bas : App.tsx le rend dans une vue sans marge basse.
import React, { useEffect, useRef, useState } from "react";
import { View, Text, Pressable, StyleSheet, ScrollView, TextInput, Image, ActivityIndicator, Switch, Animated, Easing } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { useAudioPlayer } from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import { httpsCallable } from "firebase/functions";
import { functions } from "../../lib/firebase";
import { Goal, Blocker, VoiceKey, FeedbackStyle, Profile, saveProfile } from "../../lib/profile";
import type { Level } from "../../lib/level";
import { COACHES, LessonCoach, coachForVoice, CoachId } from "../../lib/learningPath/coaches";
import { getLearningPath } from "../../lib/learningPath/path";
import { syncLearningEntitlement } from "../../lib/learningPath/attempts";
import type { AttemptResult } from "../../lib/learningPath/types";
import { logOnboardingComplete, logOnbStep, logOnbAnswer, logCoachPreviewPlayed, logPaywallShown, logWelcomeConversationComplete } from "../../lib/analytics";
import { applyReminderChoices } from "../../lib/notifications";
import WelcomeTalkScreen from "./WelcomeTalkScreen";
import PaywallScreen from "../PaywallScreen";
import { O, OnbIcon, IconDisc, PrimaryCta, SecondaryLink, Title, Subtitle, CoachNote, InfoLine, Chip, CoachMedallion, OnbIconName } from "../../components/onbUi";

const translateText = httpsCallable(functions, "translateText", { timeout: 25000 });
const BRAND_ICON = require("../../assets/icon.png");
const ILLU = {
  welcome: require("../../assets/onboarding3/illu-welcome.png"),
  hello: require("../../assets/onboarding3/illu-hello.png"),
  rhythm: require("../../assets/onboarding3/illu-rhythm.png"),
  level: require("../../assets/onboarding3/illu-level.png"),
  interests: require("../../assets/onboarding3/illu-interests.png"),
  plan: require("../../assets/onboarding3/illu-plan.png"),
  actus: require("../../assets/onboarding2/roadmap/illu-actus.png"),
};

// Ordre des écrans (identifiants de la spec, repris tels quels dans les événements onb_step)
const STEPS = ["A1", "A2", "A3", "B1", "B2", "B3", "B4", "C1", "C2", "C3", "C4", "C5", "D1", "D2", "D3", "D4", "D5", "E1", "E2", "E3", "F1", "F2", "F3", "F4", "G1", "G2", "G3", "H1", "H2", "H3"] as const;
type StepId = (typeof STEPS)[number];
const QUIZ_FIRST = STEPS.indexOf("A2"); // la barre de progression couvre A2 → F4
const QUIZ_LAST = STEPS.indexOf("F4");

type Option = { key: string; label: string; emoji: string };
const GOALS: (Option & { key: Goal; where: string })[] = [
  { key: "voyage", label: "Voyager", emoji: "✈️", where: "tes voyages" },
  { key: "travail", label: "Mon travail", emoji: "💼", where: "ton travail" },
  { key: "etudes", label: "Mes études", emoji: "🎓", where: "tes études" },
  { key: "quotidien", label: "Le quotidien", emoji: "💬", where: "ton quotidien" },
];
const SKILLS: Record<string, string[]> = {
  voyage: ["Commander au restaurant", "Demander mon chemin", "Discuter à l'hôtel", "Parler avec des inconnus", "Gérer un imprévu"],
  travail: ["Me présenter", "Participer à une réunion", "Passer un entretien", "Parler au téléphone", "Échanger avec un client"],
  etudes: ["Me présenter en cours", "Poser une question", "Faire un exposé", "Discuter avec d'autres étudiants", "Parler à un professeur"],
  quotidien: ["Faire connaissance", "Parler de moi", "Tenir une conversation", "Discuter de l'actualité", "Aider un touriste"],
};
const HORIZONS: Option[] = [
  { key: "1m", label: "Dans 1 mois", emoji: "🚀" },
  { key: "3m", label: "Dans 2 ou 3 mois", emoji: "📅" },
  { key: "6m", label: "Dans 6 mois", emoji: "🗓️" },
  { key: "none", label: "Rien ne presse", emoji: "🌱" },
];
const YES_NO: Option[] = [{ key: "yes", label: "Oui", emoji: "👍" }, { key: "no", label: "Non", emoji: "👎" }];
const CONFIDENCE: (Option & { value: number })[] = [
  { key: "1", value: 1, label: "Je n'ose pas du tout", emoji: "😰" },
  { key: "2", value: 2, label: "C'est très stressant", emoji: "😟" },
  { key: "3", value: 3, label: "Un peu stressant", emoji: "😬" },
  { key: "4", value: 4, label: "Plutôt à l'aise", emoji: "🙂" },
  { key: "5", value: 5, label: "À l'aise", emoji: "😎" },
];
const AI_FEELING: Option[] = [
  { key: "excited", label: "Hâte d'essayer", emoji: "🤩" },
  { key: "curious", label: "Ça m'intrigue", emoji: "🧐" },
  { key: "careful", label: "Je me méfie un peu, mais je tente", emoji: "🤔" },
  { key: "unsure", label: "Je ne sais pas encore", emoji: "🤷" },
];
const COACH_STYLE: Option[] = [
  { key: "friendly", label: "Amical et détendu", emoji: "👋" },
  { key: "structured", label: "Structuré et précis", emoji: "📐" },
  { key: "fun", label: "Drôle et léger", emoji: "😄" },
];
const CORRECTION: (Option & { key: FeedbackStyle; planFr: string })[] = [
  { key: "strict", label: "À chaque fois", emoji: "🎯", planFr: "corrige chaque faute" },
  { key: "balanced", label: "Seulement les plus importantes", emoji: "⚖️", planFr: "corrige l'essentiel" },
  { key: "soft", label: "Le moins possible, je veux d'abord oser", emoji: "🌱", planFr: "te laisse d'abord oser" },
];
const ACCENTS: Option[] = [{ key: "us", label: "Américain", emoji: "🇺🇸" }, { key: "uk", label: "Britannique", emoji: "🇬🇧" }];
const COACHES_BY_ACCENT: Record<string, CoachId[]> = { us: ["us_female", "us_male"], uk: ["uk_female", "uk_male"] };
const INTERESTS: Option[] = [
  { key: "Sport", label: "Sport", emoji: "⚽" }, { key: "Cuisine", label: "Cuisine", emoji: "🍳" }, { key: "Voyages", label: "Voyages", emoji: "🌍" },
  { key: "Cinéma et séries", label: "Cinéma et séries", emoji: "🎬" }, { key: "Musique", label: "Musique", emoji: "🎵" }, { key: "Jeux vidéo", label: "Jeux vidéo", emoji: "🎮" },
  { key: "Tech", label: "Tech", emoji: "💻" }, { key: "Mode", label: "Mode", emoji: "👗" }, { key: "Animaux", label: "Animaux", emoji: "🐶" },
  { key: "Famille", label: "Famille", emoji: "👨‍👩‍👧" }, { key: "Actualité", label: "Actualité", emoji: "📰" }, { key: "Livres", label: "Livres", emoji: "📚" },
];
const MINUTES: { value: number; monthFr: string }[] = [
  { value: 2, monthFr: "1 h" }, { value: 5, monthFr: "2 h 30" }, { value: 10, monthFr: "5 h" }, { value: 15, monthFr: "7 h 30" },
];
const LEVEL_FR: Record<string, string> = { A1: "Tu débutes", A2: "Tu as quelques bases", B1: "Tu peux déjà discuter" };

type Answers = {
  name: string;
  goal: Goal | null;
  skills: string[];
  horizon: string | null;
  canIntroduce: boolean | null;
  canChat5: boolean | null;
  canUnderstand: boolean | null;
  confidence: number | null;
  aiFeeling: string | null;
  coachStyle: string | null;
  correction: FeedbackStyle | null;
  accent: string | null;
  coachId: CoachId;
  interests: string[];
  dailyMinutes: number | null;
};
const EMPTY: Answers = {
  name: "", goal: null, skills: [], horizon: null, canIntroduce: null, canChat5: null, canUnderstand: null, confidence: null,
  aiFeeling: null, coachStyle: null, correction: null, accent: null, coachId: "us_male", interests: [], dailyMinutes: null,
};

// Niveau de départ déduit des trois questions oui / non (pas de test) : sert au niveau des leçons et des actus
function levelOf(a: Answers): Level {
  if (a.canIntroduce && a.canChat5) return "B1" as Level;
  if (a.canIntroduce || a.canChat5 || a.canUnderstand) return "A2" as Level;
  return "A1" as Level;
}
const yn = (v: boolean | null) => (v === null ? null : v ? "yes" : "no");

export default function OnboardingQuizFlow({ premium = false, onLogin, onDone }: {
  premium?: boolean; // déjà abonné (réinstallation) : aucune offre affichée
  onLogin?: () => void;
  onDone: () => void; // onboarding terminé → accueil de l'app
}) {
  const insets = useSafeAreaInsets();
  const [index, setIndex] = useState(0);
  const [a, setA] = useState<Answers>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [talkSkipped, setTalkSkipped] = useState(false);
  const [notifNews, setNotifNews] = useState(true);
  const [notifExpr, setNotifExpr] = useState(true);
  const [notifBusy, setNotifBusy] = useState(false);
  const [notifsOn, setNotifsOn] = useState(false);
  const [previewBusy, setPreviewBusy] = useState<string | null>(null);
  const [nextLessons, setNextLessons] = useState<string[]>([]);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const player = useAudioPlayer();
  const speechRate = 0.95;

  const step: StepId = STEPS[index];
  const coach: LessonCoach = COACHES[a.coachId] ?? coachForVoice(null);
  const firstName = a.name.trim();
  const goalDef = GOALS.find((g) => g.key === a.goal) ?? GOALS[0];
  const level = levelOf(a);
  const coachPronoun = coach.presentation === "female" ? "elle" : "il";
  const set = (patch: Partial<Answers>) => setA((prev) => ({ ...prev, ...patch }));

  useEffect(() => { logOnbStep(step); }, [step]);
  useEffect(() => () => { try { player.pause(); } catch {} if (advanceTimer.current) clearTimeout(advanceTimer.current); }, []);

  const goTo = (id: StepId) => setIndex(STEPS.indexOf(id));
  const next = () => setIndex((i) => Math.min(i + 1, STEPS.length - 1));
  const back = () => setIndex((i) => Math.max(i - 1, 0));
  // Choix unique : la réponse s'affiche sélectionnée un court instant, puis l'écran suivant arrive tout seul
  const pick = (patch: Partial<Answers>, value: string, stay = false) => {
    set(patch);
    logOnbAnswer(step, value);
    if (stay) return;
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    advanceTimer.current = setTimeout(next, 260);
  };

  // D5 — écoute de la voix du coach (vraie voix configurée, phrase courte)
  const previewVoice = async (c: LessonCoach) => {
    if (previewBusy) return;
    setPreviewBusy(c.id);
    try {
      const res: any = await translateText({ text: `Hi! I'm ${c.displayName}. Nice to meet you.`, mode: "speak", voice: c.voice, speakingRate: speechRate });
      if (res.data?.audioBase64) {
        const p = FileSystem.cacheDirectory + `coach_preview_${c.id}_${Date.now()}.mp3`;
        await FileSystem.writeAsStringAsync(p, res.data.audioBase64, { encoding: FileSystem.EncodingType.Base64 });
        player.replace(p); player.play();
        logCoachPreviewPlayed(c.id);
      }
    } catch (e) { console.warn("Écoute du coach échouée:", e); }
    finally { setPreviewBusy(null); }
  };

  // Profil enregistré avant la première conversation : le serveur y lit le prénom, la voix, le niveau et le ton du coach.
  const persist = async (skipTalk: boolean) => {
    if (saving) return;
    setSaving(true); setSaveError(null);
    try {
      const blockers: Blocker[] = [];
      if (a.confidence !== null && a.confidence <= 2) blockers.push("dare");
      if (a.canUnderstand === false) blockers.push("listening");
      await saveProfile({
        name: firstName || undefined,
        goals: a.goal ? [a.goal] : [],
        blockers,
        level,
        testScore: null,
        voice: coach.voice as VoiceKey,
        feedbackStyle: a.correction ?? "balanced",
        challenge: true,
        confidence: a.confidence ?? undefined,
        interests: a.interests,
        onboardingVersion: 3,
        onboardingStep: skipTalk ? "plan" : "talk",
      });
      // Réponses propres au quiz : écrites à part, pour qu'un refus d'écriture ne bloque jamais l'onboarding.
      // On attend la fin de l'écriture : le coach lit ces réponses (compétences visées) au démarrage de la conversation.
      const extras = {
        onboardingVariant: "B",
        onboardingQuiz: {
          skills: a.skills, horizon: a.horizon, aiFeeling: a.aiFeeling, coachStyle: a.coachStyle, dailyMinutes: a.dailyMinutes,
          canIntroduce: a.canIntroduce, canChat5: a.canChat5, canUnderstand: a.canUnderstand,
        },
      };
      try { await saveProfile(extras as Omit<Profile, "onboarded">); } catch (e) { console.warn("Réponses du quiz non enregistrées:", e); }
      try { player.pause(); } catch {}
      logOnbAnswer("G1", skipTalk ? "skipped" : "started");
      if (skipTalk) { setTalkSkipped(true); goTo("H1"); } else goTo("G2");
    } catch (e) {
      console.warn("Sauvegarde onboarding échouée:", e);
      setSaveError("Impossible d'enregistrer tes choix. Vérifie ta connexion et réessaie.");
    } finally { setSaving(false); }
  };

  const onTalkDone = (r: AttemptResult) => {
    setResult(r);
    logWelcomeConversationComplete(); // première conversation terminée (événement « Complete Tutorial » des campagnes)
    saveProfile({ onboardingStep: "talk_summary" }).catch(() => {});
    goTo("G3");
  };

  // F2 — « Activer » : enregistre les choix et demande l'autorisation du système ; « Plus tard » : rien n'est demandé ni programmé
  const finishNotifs = async (activate: boolean) => {
    if (notifBusy) return;
    setNotifBusy(true);
    let granted = false;
    try { granted = await applyReminderChoices(activate ? { news: notifNews, expression: notifExpr } : { news: false, expression: false }); }
    finally { setNotifBusy(false); }
    setNotifsOn(activate && granted);
    logOnbAnswer("F2", activate ? (granted ? "granted" : "refused") : "later");
    next();
  };

  const finish = () => {
    saveProfile({ presentationDiscoveryGranted: true, onboardingStep: "done" }).catch(() => {});
    logOnboardingComplete();
    onDone();
  };
  const toOffer = () => {
    if (premium) { finish(); return; }
    logPaywallShown("onboarding_plan");
    goTo("H3");
  };

  // H2 — premières situations du parcours ; la carte est simplement absente si la lecture échoue
  useEffect(() => {
    if (step !== "H1") return;
    getLearningPath(false).then((view: any) => {
      const titles = (view?.nodes ?? []).map((n: any) => n?.lesson?.titleFr).filter((t: any) => typeof t === "string" && t);
      setNextLessons(titles.slice(0, 5));
    }).catch(() => {});
  }, [step]);

  const pad = { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12 };
  const progress = index >= QUIZ_FIRST && index <= QUIZ_LAST ? (index - QUIZ_FIRST + 1) / (QUIZ_LAST - QUIZ_FIRST + 2) : null;

  // ---------------- Gabarits ----------------
  const header = (onBack: (() => void) | null = back) => (
    <View style={st.topBar}>
      {onBack ? (
        <Pressable onPress={onBack} hitSlop={12} style={st.backBtn} accessibilityRole="button" accessibilityLabel="Retour"><OnbIcon name="chevron-left" size={24} /></Pressable>
      ) : <View style={st.backBtn} />}
      {progress !== null ? (
        <View style={st.track} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(progress * 100) }}>
          <View style={[st.trackFill, { width: `${Math.round(progress * 100)}%` }]} />
        </View>
      ) : <View style={{ flex: 1 }} />}
      <View style={st.backBtn} />
    </View>
  );

  const frame = (body: React.ReactNode, footer: React.ReactNode, onBack: (() => void) | null = back) => (
    <View style={[st.screen, pad]}>
      <StatusBar style="dark" />
      {header(onBack)}
      <ScrollView contentContainerStyle={st.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>{body}</ScrollView>
      {footer}
    </View>
  );

  const optionRow = (o: Option, selected: boolean, onPress: () => void, multi = false) => (
    <Pressable key={o.key} onPress={onPress} style={[st.option, selected && st.optionOn]} accessibilityRole={multi ? "checkbox" : "radio"} accessibilityState={{ checked: selected }} accessibilityLabel={o.label}>
      <Text style={st.optionEmoji}>{o.emoji}</Text>
      <Text style={st.optionLabel}>{o.label}</Text>
      {multi ? <View style={[st.box, selected && st.boxOn]}>{selected ? <OnbIcon name="check" size={14} tint="#fff" /> : null}</View> : null}
    </Pressable>
  );

  // Question à choix unique : passe à la suite toute seule
  const single = (title: string, subtitle: string | null, options: Option[], selectedKey: string | null, onPick: (o: Option) => void, extra?: React.ReactNode, footer?: React.ReactNode) =>
    frame(
      <>
        <Title center>{title}</Title>
        {subtitle ? <Subtitle center>{subtitle}</Subtitle> : null}
        <View style={st.options}>{options.map((o) => optionRow(o, selectedKey === o.key, () => onPick(o)))}</View>
        {extra}
      </>,
      footer ?? null,
    );

  // Écran d'encouragement : une illustration, un titre, une phrase
  const breather = (image: any, title: string, body: string, cta = "Continuer") =>
    frame(
      <View style={{ alignItems: "center" }}>
        <Image source={image} style={st.illu} resizeMode="contain" />
        <Title center>{title}</Title>
        <Subtitle center>{body}</Subtitle>
      </View>,
      <PrimaryCta label={cta} onPress={next} />,
    );

  // ---------------- A — Accueil ----------------
  if (step === "A1") {
    return (
      <View style={[st.screen, pad]}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
          <View style={st.brandRow}>
            <Image source={BRAND_ICON} style={st.brandIcon} />
            <View><Text style={st.brandName}>d<Text style={{ color: O.primary }}>é</Text>clic</Text><Text style={st.brandSub}>ANGLAIS</Text></View>
          </View>
          <Image source={ILLU.welcome} style={st.heroIllu} resizeMode="contain" />
          <Text style={st.heroTitle}>Parle anglais{"\n"}<Text style={{ color: O.primary }}>sans bloquer.</Text></Text>
          <Text style={st.heroBody}>Réponds à quelques questions : on prépare ton parcours en 2 minutes.</Text>
        </ScrollView>
        <PrimaryCta label="Commencer" onPress={next} />
        {onLogin ? <SecondaryLink label="J'ai déjà un compte" onPress={onLogin} /> : null}
      </View>
    );
  }

  if (step === "A2") {
    return (
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        {frame(
          <>
            <Title center>Comment veux-tu{"\n"}qu'on t'appelle ?</Title>
            <Subtitle center>Ton coach t'appellera par ton prénom.</Subtitle>
            <TextInput value={a.name} onChangeText={(name) => set({ name })} placeholder="Ton prénom ou pseudo" placeholderTextColor={O.muted} style={st.input} maxLength={24} returnKeyType="done" autoFocus onSubmitEditing={() => { if (firstName) next(); }} accessibilityLabel="Ton prénom ou pseudo" />
          </>,
          <PrimaryCta label="Continuer" onPress={next} disabled={firstName.length === 0} />,
        )}
      </KeyboardAvoidingView>
    );
  }

  if (step === "A3") return breather(ILLU.hello, `Ravi de te rencontrer,\n${firstName} !`, "On commence par ton objectif.");

  // ---------------- B — Objectif ----------------
  if (step === "B1") return single("Pourquoi veux-tu\nparler anglais ?", "On adapte ton parcours.", GOALS, a.goal, (o) => pick({ goal: o.key as Goal, skills: a.goal === o.key ? a.skills : [] }, o.key));

  if (step === "B2") {
    const list = SKILLS[a.goal ?? "voyage"] ?? SKILLS.voyage;
    const toggle = (s: string) => set({ skills: a.skills.includes(s) ? a.skills.filter((x) => x !== s) : [...a.skills, s] });
    return frame(
      <>
        <Title center>Qu'est-ce que tu veux{"\n"}réussir ?</Title>
        <Subtitle center>Choisis tout ce qui compte pour toi.</Subtitle>
        <View style={st.options}>{list.map((s) => optionRow({ key: s, label: s, emoji: "🎯" }, a.skills.includes(s), () => toggle(s), true))}</View>
      </>,
      <PrimaryCta label="Continuer" onPress={() => { logOnbAnswer("B2", a.skills.join(" | ")); next(); }} disabled={a.skills.length === 0} />,
    );
  }

  if (step === "B3") return single("Quand veux-tu sentir\nune vraie différence ?", null, HORIZONS, a.horizon, (o) => pick({ horizon: o.key }, o.key));
  if (step === "B4") return breather(ILLU.rhythm, "Le secret,\nc'est la régularité", "Deux minutes à l'oral chaque jour valent mieux qu'une heure de grammaire par semaine. Avec Déclic, tu parles dès aujourd'hui.");

  // ---------------- C — Niveau ----------------
  if (step === "C1") return breather(ILLU.level, "On regarde\noù tu en es", "Tu n'es pas seul : beaucoup de francophones comprennent l'anglais, mais bloquent au moment de parler.");
  if (step === "C2") return single("Peux-tu te présenter en anglais sans trop hésiter ?", null, YES_NO, yn(a.canIntroduce), (o) => pick({ canIntroduce: o.key === "yes" }, o.key));
  if (step === "C3") return single("Peux-tu tenir 5 minutes de conversation sur un sujet familier ?", null, YES_NO, yn(a.canChat5), (o) => pick({ canChat5: o.key === "yes" }, o.key));
  if (step === "C4") {
    // « Non » : on reste sur l'écran pour rassurer, puis « Continuer »
    return single("Comprends-tu un anglophone qui parle à vitesse normale ?", null, YES_NO, yn(a.canUnderstand),
      (o) => pick({ canUnderstand: o.key === "yes" }, o.key, o.key === "no"),
      a.canUnderstand === false ? <View style={{ marginTop: 16 }}><CoachNote icon="ear" title="L'écoute se travaille aussi." body="Chaque matin, l'actu du jour à lire et à écouter en anglais simple." /></View> : null,
      a.canUnderstand === false ? <PrimaryCta label="Continuer" onPress={next} /> : null);
  }
  if (step === "C5") return single("À l'oral,\ntu te sens comment ?", "Ton coach s'adapte à toi.", CONFIDENCE, a.confidence === null ? null : String(a.confidence), (o) => pick({ confidence: Number(o.key) }, o.key));

  // ---------------- D — Le coach idéal ----------------
  if (step === "D1") return single("Parler à un coach IA,\nça te fait quoi ?", null, AI_FEELING, a.aiFeeling, (o) => pick({ aiFeeling: o.key }, o.key));
  if (step === "D2") return single("Quel style de coach\nte convient ?", null, COACH_STYLE, a.coachStyle, (o) => pick({ coachStyle: o.key }, o.key));
  if (step === "D3") return single("Veux-tu que ton coach\ncorrige tes fautes ?", "Tu pourras changer d'avis à tout moment.", CORRECTION, a.correction, (o) => pick({ correction: o.key as FeedbackStyle }, o.key));
  if (step === "D4") {
    return single("Quel accent\nveux-tu entendre ?", null, ACCENTS, a.accent, (o) => {
      const ids = COACHES_BY_ACCENT[o.key];
      pick({ accent: o.key, coachId: ids.includes(a.coachId) ? a.coachId : ids[0] }, o.key);
    });
  }
  if (step === "D5") {
    const ids = COACHES_BY_ACCENT[a.accent ?? "us"] ?? COACHES_BY_ACCENT.us;
    return frame(
      <>
        <Title center>Choisis ton coach</Title>
        <Subtitle center>Écoute sa voix, puis fais ton choix.</Subtitle>
        <View style={st.coachGrid}>
          {ids.map((id) => {
            const c = COACHES[id]; if (!c?.enabled) return null;
            const on = a.coachId === id;
            return (
              <Pressable key={id} onPress={() => set({ coachId: id })} style={[st.coachCard, on && st.coachCardOn]} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`${c.displayName}, ${c.accentLabel}`}>
                <View style={[st.coachImgWrap, { backgroundColor: c.tint }]}>
                  <Image source={c.paywall} style={st.coachImg} resizeMode="contain" />
                  {on && <View style={st.coachCheck}><OnbIcon name="check" size={14} tint="#fff" /></View>}
                </View>
                <Text style={st.coachName}>{c.displayName}</Text>
                <Pressable onPress={() => previewVoice(c)} style={st.listenBtn} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Écouter la voix de ${c.displayName}`}>
                  {previewBusy === id ? <ActivityIndicator size="small" color={O.ink} /> : <><OnbIcon name="volume" size={16} tint={O.ink} /><Text style={st.listenText}>Écouter</Text></>}
                </Pressable>
              </Pressable>
            );
          })}
        </View>
        <View style={{ marginTop: 16 }}><InfoLine text="Tu pourras changer de coach quand tu veux." /></View>
      </>,
      <PrimaryCta label={`Continuer avec ${coach.displayName}`} onPress={() => { logOnbAnswer("D5", coach.id); try { player.pause(); } catch {} next(); }} />,
    );
  }

  // ---------------- E — Centres d'intérêt ----------------
  if (step === "E1") return breather(ILLU.interests, "Parle-nous\nun peu de toi", `${coach.displayName} parlera de ce qui t'intéresse vraiment.`);
  if (step === "E2") {
    const toggle = (k: string) => set({ interests: a.interests.includes(k) ? a.interests.filter((x) => x !== k) : [...a.interests, k] });
    return frame(
      <>
        <Title center>Qu'est-ce qui{"\n"}t'intéresse ?</Title>
        <Subtitle center>Choisis-en au moins un.</Subtitle>
        <View style={st.pills}>
          {INTERESTS.map((o) => {
            const on = a.interests.includes(o.key);
            return (
              <Pressable key={o.key} onPress={() => toggle(o.key)} style={[st.pill, on && st.pillOn]} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={o.label}>
                <Text style={st.pillEmoji}>{o.emoji}</Text><Text style={st.pillLabel}>{o.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </>,
      <PrimaryCta label="Continuer" onPress={() => { logOnbAnswer("E2", a.interests.join(" | ")); next(); }} disabled={a.interests.length === 0} />,
    );
  }
  if (step === "E3") return breather(ILLU.actus, "L'actu du jour,\nen anglais", "Chaque matin, 5 actus françaises en anglais simple. Tu lis, tu fais le quiz, puis tu la racontes à ton coach.");

  // ---------------- F — Rythme et engagement ----------------
  if (step === "F1") {
    const chosen = MINUTES.find((m) => m.value === a.dailyMinutes);
    return frame(
      <>
        <Title center>Combien de temps{"\n"}par jour ?</Title>
        <Subtitle center>{chosen ? `Soit environ ${chosen.monthFr} de conversation par mois.` : "Même 2 minutes suffisent pour progresser."}</Subtitle>
        <View style={st.minutes}>
          {MINUTES.map((m) => {
            const on = a.dailyMinutes === m.value;
            return (
              <Pressable key={m.value} onPress={() => set({ dailyMinutes: m.value })} style={[st.minute, on && st.minuteOn]} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={`${m.value} minutes par jour`}>
                <Text style={st.minuteValue}>{m.value}</Text><Text style={st.minuteUnit}>min</Text>
              </Pressable>
            );
          })}
        </View>
      </>,
      <PrimaryCta label="Continuer" onPress={() => { logOnbAnswer("F1", String(a.dailyMinutes)); next(); }} disabled={a.dailyMinutes === null} />,
    );
  }

  if (step === "F2") {
    const rows: { key: string; icon: OnbIconName; bg: string; tint: string; title: string; desc: string; value: boolean; set: (v: boolean) => void }[] = [
      { key: "news", icon: "clock", bg: "#E3F0FB", tint: "#2E6BB5", title: "Les actus du jour", desc: "Chaque matin : quelques actus à lire en anglais.", value: notifNews, set: setNotifNews },
      { key: "expr", icon: "sparkles", bg: "#FFE4CC", tint: O.primary, title: "L'expression du jour", desc: "Chaque fin de journée : une expression utile, en 30 secondes.", value: notifExpr, set: setNotifExpr },
    ];
    return frame(
      <>
        <View style={{ alignItems: "center" }}><CoachMedallion source={coach.poster} /></View>
        <Title center>Reste dans le rythme</Title>
        <Subtitle center>Un petit rappel chaque jour, c'est ce qui fait progresser. Tu choisis ce que tu reçois.</Subtitle>
        <View style={{ gap: 12, marginTop: 22 }}>
          {rows.map((r) => (
            <View key={r.key} style={st.notifRow}>
              <IconDisc name={r.icon} bg={r.bg} tint={r.tint} size={48} iconSize={24} />
              <View style={{ flex: 1 }}><Text style={st.rowTitle}>{r.title}</Text><Text style={st.rowDesc}>{r.desc}</Text></View>
              <Switch value={r.value} onValueChange={r.set} trackColor={{ true: O.primary, false: O.border }} thumbColor="#fff" accessibilityLabel={r.title} />
            </View>
          ))}
        </View>
        <View style={{ marginTop: 18 }}><InfoLine text="Tu pourras changer d'avis dans ton profil." /></View>
      </>,
      <>
        <PrimaryCta label="Activer les notifications" onPress={() => finishNotifs(true)} busy={notifBusy} disabled={!notifNews && !notifExpr} />
        <SecondaryLink label="Plus tard" onPress={() => finishNotifs(false)} />
      </>,
    );
  }

  if (step === "F3") return <CommitScreen name={firstName} pad={pad} onBack={back} onDone={() => { logOnbAnswer("F3", "committed"); next(); }} />;

  if (step === "F4") {
    return (
      <View style={[st.screen, pad, { backgroundColor: O.primary, justifyContent: "center" }]}>
        <StatusBar style="dark" />
        <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
          <Image source={BRAND_ICON} style={st.dealIcon} />
          <Text style={st.dealTitle}>Marché conclu,{"\n"}{firstName} !</Text>
          <Text style={st.dealBody}>Tu l'as dit, on le fait ensemble.</Text>
        </View>
        <Pressable onPress={next} style={st.ctaNavy} accessibilityRole="button"><Text style={st.ctaNavyText} maxFontSizeMultiplier={1.3}>Continuer</Text></Pressable>
      </View>
    );
  }

  // ---------------- G — Première conversation ----------------
  if (step === "G1") {
    return frame(
      <View style={{ alignItems: "center" }}>
        <CoachMedallion source={coach.poster} size={132} check={false} />
        <Title center>On fait ta première{"\n"}conversation ?</Title>
        <Subtitle center>2 minutes avec {coach.displayName}. Pas de note, pas de piège.</Subtitle>
        <View style={[st.card, { alignSelf: "stretch", gap: 12 }]}>
          {["Tu dis bonjour à ton coach", "Tu réponds à deux ou trois questions simples", `Si tu bloques, ${coachPronoun} t'aide en français`].map((t, i) => (
            <View key={t} style={st.goalRow}><View style={st.goalNum}><Text style={st.goalNumText}>{i + 1}</Text></View><Text style={st.goalText}>{t}</Text></View>
          ))}
        </View>
        {saveError ? <Text style={st.error}>{saveError}</Text> : null}
      </View>,
      <>
        <PrimaryCta label="C'est parti" onPress={() => persist(false)} busy={saving} />
        <View style={st.micNote}><OnbIcon name="mic" size={14} tint={O.muted} /><Text style={st.micNoteText}>Tu parles, ou tu écris si tu préfères.</Text></View>
        <SecondaryLink label="Pas maintenant" onPress={() => persist(true)} />
      </>,
    );
  }

  if (step === "G2") {
    return (
      <View style={{ flex: 1, backgroundColor: O.bg, paddingBottom: insets.bottom }}>
        <WelcomeTalkScreen coach={coach} level={level} speechRate={speechRate} onDone={(r) => onTalkDone(r)} onBack={() => goTo("G1")} />
      </View>
    );
  }

  if (step === "G3" && result) {
    const achieved = result.criteria.filter((c) => c.status === "achieved");
    const remaining = result.criteria.filter((c) => c.status !== "achieved");
    return (
      <View style={[st.screen, pad]}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
          <View style={{ alignItems: "center", marginTop: 8 }}>
            <CoachMedallion source={coach.poster} />
            <Title center>Ta première conversation{"\n"}en anglais, c'est fait.</Title>
            <Subtitle center>{`${firstName}, tu viens d'échanger avec ${coach.displayName}.`}</Subtitle>
          </View>
          <View style={[st.card, { gap: 10 }]}>
            {achieved.map((c) => <View key={c.id} style={st.doneRow}><View style={st.doneCheck}><OnbIcon name="check" size={14} tint="#fff" /></View><Text style={st.doneText}>{c.doneFr}</Text></View>)}
            {remaining.map((c) => <View key={c.id} style={st.doneRow}><View style={[st.doneCheck, { backgroundColor: O.border }]}><OnbIcon name="circle" size={14} tint={O.muted} /></View><Text style={[st.doneText, { color: O.muted }]}>{c.doneFr}</Text></View>)}
          </View>
          <View style={[st.card, st.levelCard]}>
            <IconDisc name="bars" bg={O.lavender} tint={O.lavenderInk} size={48} iconSize={24} />
            <View style={{ flex: 1 }}><Text style={st.rowDesc}>Ton niveau de départ</Text><Text style={st.rowTitle}>{LEVEL_FR[level] ?? LEVEL_FR.A2}</Text></View>
          </View>
        </ScrollView>
        <PrimaryCta label="Voir mon parcours" onPress={() => goTo("H1")} />
      </View>
    );
  }
  if (step === "G3") { goTo("H1"); return null; } // pas de bilan (reprise) : on passe au plan

  // ---------------- H — Plan et offre ----------------
  if (step === "H1") return <PreparingScreen pad={pad} onDone={() => goTo("H2")} />;

  if (step === "H2") {
    const correction = CORRECTION.find((c) => c.key === (a.correction ?? "balanced")) ?? CORRECTION[1];
    const minutes = a.dailyMinutes ?? 2;
    return (
      <View style={[st.screen, pad]}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={st.scroll} showsVerticalScrollIndicator={false}>
          <Image source={ILLU.plan} style={st.planIllu} resizeMode="contain" />
          <Title center>{firstName ? `${firstName}, ton parcours\nest prêt` : "Ton parcours\nest prêt"}</Title>
          <Subtitle center>Préparé avec tes réponses, rien que pour toi.</Subtitle>

          <PlanCard emoji={goalDef.emoji} title="Ton objectif" body={`Parler anglais pour ${goalDef.where}.`}>
            {a.skills.length ? <View style={st.chips}>{a.skills.map((s) => <Chip key={s} label={s} />)}</View> : null}
          </PlanCard>
          <PlanCard emoji="📈" title="Ton niveau de départ" body={`${LEVEL_FR[level] ?? LEVEL_FR.A2}. Tes leçons et tes actus commencent à ce niveau.`} />
          <PlanCard emoji="🎧" title="Ton coach" body={`${coach.displayName}, ${coach.accentLabel.toLowerCase()}. ${coachPronoun === "elle" ? "Elle" : "Il"} ${correction.planFr} et t'aide en français quand tu bloques.`} avatar={coach.poster} />
          {a.interests.length ? (
            <PlanCard emoji="✨" title="Tes centres d'intérêt" body="Tes conversations tourneront autour de ce que tu aimes.">
              <View style={st.chips}>{a.interests.map((s) => <Chip key={s} label={s} bg={O.mint} />)}</View>
            </PlanCard>
          ) : null}
          {nextLessons.length ? (
            <PlanCard emoji="🗺️" title="Tes premières situations" body="">
              <View style={{ gap: 8 }}>
                {nextLessons.map((t, i) => <View key={`${i}-${t}`} style={st.goalRow}><View style={st.goalNum}><Text style={st.goalNumText}>{i + 1}</Text></View><Text style={st.goalText}>{t}</Text></View>)}
              </View>
            </PlanCard>
          ) : null}
          <PlanCard emoji="🔥" title="Ton rythme" body={`${minutes} minutes par jour${notifsOn ? ", avec un rappel pour ne pas oublier" : ""}. Chaque matin, l'actu du jour en anglais.`} />
          {talkSkipped ? <View style={{ marginTop: 14 }}><InfoLine text={`Ta première conversation avec ${coach.displayName} t'attend sur l'accueil.`} /></View> : null}
        </ScrollView>
        <PrimaryCta label={premium ? "Découvrir mon parcours" : "Continuer"} onPress={toOffer} />
      </View>
    );
  }

  // H3 — offre : la croix ramène à l'accueil, où la première leçon du parcours reste offerte
  if (step === "H3") {
    return (
      <View style={{ flex: 1, backgroundColor: O.bg, paddingBottom: insets.bottom }}>
        <StatusBar style="dark" />
        <PaywallScreen dismissable freeLessonLink onClose={finish} onPurchased={() => { syncLearningEntitlement(); finish(); }} />
      </View>
    );
  }

  return null;
}

// F3 — engagement : l'utilisateur maintient le logo appuyé ; un anneau se remplit, puis l'écran suivant arrive
const HOLD_MS = 1500;
function CommitScreen({ name, pad, onBack, onDone }: { name: string; pad: { paddingTop: number; paddingBottom: number }; onBack: () => void; onDone: () => void }) {
  const fill = useRef(new Animated.Value(0)).current;
  const doneRef = useRef(false);
  const press = () => {
    if (doneRef.current) return;
    Animated.timing(fill, { toValue: 1, duration: HOLD_MS, easing: Easing.linear, useNativeDriver: true }).start(({ finished }) => {
      if (!finished || doneRef.current) return;
      doneRef.current = true;
      onDone();
    });
  };
  const release = () => {
    if (doneRef.current) return;
    fill.stopAnimation();
    Animated.timing(fill, { toValue: 0, duration: 200, useNativeDriver: true }).start();
  };
  return (
    <View style={[st.screen, pad]}>
      <StatusBar style="dark" />
      <View style={st.topBar}>
        <Pressable onPress={onBack} hitSlop={12} style={st.backBtn} accessibilityRole="button" accessibilityLabel="Retour"><OnbIcon name="chevron-left" size={24} /></Pressable>
      </View>
      <Title center>Moi, {name},{"\n"}je m'engage à parler{"\n"}anglais chaque jour.</Title>
      <Subtitle center>Un peu chaque jour, c'est comme ça qu'on débloque l'oral.</Subtitle>
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
        <Pressable onPressIn={press} onPressOut={release} style={st.holdWrap} accessibilityRole="button" accessibilityLabel="Maintiens appuyé pour valider ton engagement" accessibilityHint="Appui long d'une seconde et demie">
          <View style={st.holdRest} />
          <Animated.View style={[st.holdRing, { opacity: fill.interpolate({ inputRange: [0, 0.05, 1], outputRange: [0, 0.35, 0.9] }), transform: [{ scale: fill.interpolate({ inputRange: [0, 1], outputRange: [0.62, 1] }) }] }]} />
          <Image source={BRAND_ICON} style={st.holdIcon} />
        </Pressable>
        <Text style={st.holdHint}>Maintiens le logo appuyé pour valider</Text>
      </View>
      {/* Autre moyen de valider, pour qui ne peut pas faire d'appui long */}
      <SecondaryLink label="Valider sans maintenir" onPress={() => { if (!doneRef.current) { doneRef.current = true; onDone(); } }} />
    </View>
  );
}

// H1 — préparation du parcours : un pourcentage qui monte et quatre lignes qui se cochent, puis le plan
const PREPARE_MS = 4500;
const PREPARE_LINES = ["Tes objectifs", "Ton niveau", "Ton coach", "Tes premières situations"];
function PreparingScreen({ pad, onDone }: { pad: { paddingTop: number; paddingBottom: number }; onDone: () => void }) {
  const [pct, setPct] = useState(0);
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const id = value.addListener(({ value: v }) => setPct(Math.round(v * 100)));
    let timer: ReturnType<typeof setTimeout> | null = null;
    Animated.timing(value, { toValue: 1, duration: PREPARE_MS, easing: Easing.inOut(Easing.cubic), useNativeDriver: false }).start(({ finished }) => {
      if (finished) timer = setTimeout(onDone, 450);
    });
    return () => { value.removeListener(id); value.stopAnimation(); if (timer) clearTimeout(timer); };
  }, []);
  return (
    <View style={[st.screen, pad, { backgroundColor: O.navy, justifyContent: "center" }]}>
      <StatusBar style="light" />
      <Text style={st.prepPct} accessibilityLabel={`Préparation de ton parcours : ${pct} pour cent`}>{pct} %</Text>
      <Text style={st.prepTitle}>On prépare ton parcours…</Text>
      <View style={{ gap: 14, marginTop: 28, alignSelf: "center" }}>
        {PREPARE_LINES.map((line, i) => {
          const on = pct >= (i + 1) * 24;
          return (
            <View key={line} style={st.prepRow}>
              <View style={[st.prepCheck, on && st.prepCheckOn]}>{on ? <OnbIcon name="check" size={13} tint={O.navy} /> : null}</View>
              <Text style={[st.prepLine, on && { color: "#fff" }]}>{line}</Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

function PlanCard({ emoji, title, body, avatar, children }: { emoji: string; title: string; body: string; avatar?: any; children?: React.ReactNode }) {
  return (
    <View style={st.card}>
      <View style={st.planHead}>
        {avatar ? <Image source={avatar} style={st.planAvatar} resizeMode="cover" /> : <Text style={st.planEmoji}>{emoji}</Text>}
        <Text style={st.cardTitle}>{title}</Text>
      </View>
      {body ? <Text style={st.planBody}>{body}</Text> : null}
      {children ? <View style={{ marginTop: 12 }}>{children}</View> : null}
    </View>
  );
}

const st = StyleSheet.create({
  screen: { flex: 1, backgroundColor: O.bg, paddingHorizontal: O.gutter },
  scroll: { paddingBottom: 16 },
  topBar: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 18, minHeight: 44 },
  backBtn: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  track: { flex: 1, height: 6, borderRadius: 3, backgroundColor: "#F3E4D2", overflow: "hidden" },
  trackFill: { height: "100%", borderRadius: 3, backgroundColor: O.primary },
  brandRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10, marginBottom: 6 },
  brandIcon: { width: 44, height: 44, borderRadius: 13 },
  brandName: { fontSize: 26, fontWeight: "800", color: O.ink, letterSpacing: -0.8, lineHeight: 28 },
  brandSub: { fontSize: 10, fontWeight: "800", color: O.muted, letterSpacing: 3.5 },
  heroIllu: { width: "100%", height: 330, alignSelf: "center" },
  heroTitle: { color: O.ink, fontSize: 38, fontWeight: "800", lineHeight: 44, letterSpacing: -1, marginTop: 6 },
  heroBody: { color: O.muted, fontSize: 17, lineHeight: 25, fontWeight: "600", marginTop: 12 },
  illu: { width: 250, height: 250, marginBottom: 14 },
  input: { backgroundColor: O.surface, borderRadius: 16, borderWidth: 1.5, borderColor: O.border, paddingHorizontal: 16, paddingVertical: 16, fontSize: 18, fontWeight: "700", color: O.ink, marginTop: 26, textAlign: "center" },
  options: { gap: 12, marginTop: 24 },
  option: { flexDirection: "row", alignItems: "center", gap: 14, backgroundColor: O.surface, borderRadius: 20, paddingVertical: 16, paddingHorizontal: 16, borderWidth: 2, borderColor: "transparent", minHeight: 62 },
  optionOn: { borderColor: O.primary, backgroundColor: "#FFF7EE" },
  optionEmoji: { fontSize: 24 },
  optionLabel: { flex: 1, color: O.ink, fontSize: 16.5, fontWeight: "800", lineHeight: 22 },
  box: { width: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: O.border, alignItems: "center", justifyContent: "center" },
  boxOn: { backgroundColor: O.primary, borderColor: O.primary },
  pills: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 24, justifyContent: "center" },
  pill: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: O.surface, borderRadius: 999, paddingVertical: 12, paddingHorizontal: 16, borderWidth: 2, borderColor: "transparent", minHeight: 48 },
  pillOn: { borderColor: O.primary, backgroundColor: "#FFF7EE" },
  pillEmoji: { fontSize: 18 },
  pillLabel: { color: O.ink, fontSize: 15.5, fontWeight: "800" },
  minutes: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 26 },
  minute: { flexBasis: "47%", flexGrow: 1, backgroundColor: O.surface, borderRadius: 22, paddingVertical: 20, alignItems: "center", borderWidth: 2, borderColor: "transparent" },
  minuteOn: { borderColor: O.primary, backgroundColor: "#FFF7EE" },
  minuteValue: { color: O.ink, fontSize: 36, fontWeight: "800", letterSpacing: -1 },
  minuteUnit: { color: O.muted, fontSize: 14, fontWeight: "700" },
  coachGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 22 },
  coachCard: { flexBasis: "47%", flexGrow: 1, backgroundColor: O.surface, borderRadius: 22, padding: 10, borderWidth: 2, borderColor: "transparent", alignItems: "center" },
  coachCardOn: { borderColor: O.primary, backgroundColor: "#FFF7EE" },
  coachImgWrap: { width: "100%", aspectRatio: 1, borderRadius: 16, overflow: "hidden", alignItems: "center", justifyContent: "flex-end" },
  coachImg: { width: "100%", height: "100%" },
  coachCheck: { position: "absolute", top: 8, right: 8, width: 26, height: 26, borderRadius: 13, backgroundColor: O.primary, alignItems: "center", justifyContent: "center" },
  coachName: { color: O.ink, fontSize: 16, fontWeight: "800", marginTop: 10 },
  listenBtn: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: O.lavender, borderRadius: 999, paddingVertical: 8, paddingHorizontal: 14, marginTop: 8, minHeight: 36 },
  listenText: { color: O.ink, fontSize: 13, fontWeight: "800" },
  notifRow: { flexDirection: "row", alignItems: "center", gap: 14, backgroundColor: O.surface, borderRadius: O.radiusCard, padding: 14 },
  rowTitle: { color: O.ink, fontSize: 17, fontWeight: "800" },
  rowDesc: { color: O.muted, fontSize: 14, fontWeight: "600", marginTop: 2 },
  card: { backgroundColor: O.surface, borderRadius: O.radiusCard, padding: 16, marginTop: 14, shadowColor: "#000", shadowOpacity: 0.04, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  cardTitle: { flex: 1, color: O.ink, fontSize: 18, fontWeight: "800", letterSpacing: -0.3 },
  levelCard: { flexDirection: "row", alignItems: "center", gap: 14 },
  goalRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  goalNum: { width: 28, height: 28, borderRadius: 14, backgroundColor: O.lavender, alignItems: "center", justifyContent: "center" },
  goalNumText: { color: O.lavenderInk, fontSize: 13, fontWeight: "800" },
  goalText: { flex: 1, color: O.ink, fontSize: 15.5, fontWeight: "600", lineHeight: 21 },
  micNote: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 10 },
  micNoteText: { color: O.muted, fontSize: 12.5, fontWeight: "600" },
  error: { color: "#B3261E", fontSize: 14, fontWeight: "600", marginTop: 12, textAlign: "center" },
  doneRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  doneCheck: { width: 26, height: 26, borderRadius: 13, backgroundColor: O.success, alignItems: "center", justifyContent: "center" },
  doneText: { flex: 1, color: O.ink, fontSize: 15.5, fontWeight: "600", lineHeight: 21 },
  dealIcon: { width: 96, height: 96, borderRadius: 26, marginBottom: 26 },
  dealTitle: { color: O.ink, fontSize: 38, lineHeight: 44, fontWeight: "800", letterSpacing: -1, textAlign: "center" },
  dealBody: { color: O.ink, fontSize: 18, lineHeight: 26, fontWeight: "700", textAlign: "center", marginTop: 14 },
  ctaNavy: { backgroundColor: O.ink, borderRadius: 19, minHeight: 56, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 },
  ctaNavyText: { color: "#fff", fontSize: 17, fontWeight: "800" },
  holdWrap: { width: 210, height: 210, alignItems: "center", justifyContent: "center" },
  holdRest: { position: "absolute", width: 150, height: 150, borderRadius: 75, borderWidth: 3, borderColor: "#FFD3AE", borderStyle: "dashed" },
  holdRing: { position: "absolute", width: 210, height: 210, borderRadius: 105, backgroundColor: O.primary },
  holdIcon: { width: 112, height: 112, borderRadius: 30 },
  holdHint: { color: O.muted, fontSize: 15, fontWeight: "700", marginTop: 18, textAlign: "center" },
  prepPct: { color: O.primary, fontSize: 72, fontWeight: "800", letterSpacing: -2, textAlign: "center" },
  prepTitle: { color: "#fff", fontSize: 20, fontWeight: "800", textAlign: "center", marginTop: 6 },
  prepRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  prepCheck: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: "#5A6A8C", alignItems: "center", justifyContent: "center" },
  prepCheckOn: { backgroundColor: O.primary, borderColor: O.primary },
  prepLine: { color: "#8A97B5", fontSize: 16.5, fontWeight: "700" },
  planIllu: { width: "100%", height: 210, alignSelf: "center" },
  planHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  planEmoji: { fontSize: 22 },
  planAvatar: { width: 34, height: 34, borderRadius: 17 },
  planBody: { color: O.muted, fontSize: 15, lineHeight: 22, fontWeight: "600", marginTop: 6 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});
