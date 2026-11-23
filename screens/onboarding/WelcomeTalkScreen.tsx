// WelcomeTalkScreen — première conversation guidée de l'onboarding B (leçon C00-L02 « Première conversation ») :
// le coach se présente, fait dire « Hello » pour apprendre à se servir du micro, puis pose deux ou trois questions pour faire connaissance.
// Même moteur que les leçons et que la conversation café (startOrResumeLesson → LessonConversation → finalizeAttempt) ;
// seule différence : une bulle d'aide pointe le micro jusqu'à la première réponse. Le bilan est rendu par OnboardingQuizFlow.
import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, ActivityIndicator, Image, Animated, Easing } from "react-native";
import { StatusBar } from "expo-status-bar";
import LessonConversation, { ConversationEnd } from "../lesson/LessonConversation";
import { startOrResumeLesson, finalizeAttempt, lessonStartError, warmLessonTurn, warmFinalizeAttempt } from "../../lib/learningPath/attempts";
import type { AttemptResult, AttemptTurn, LessonAttempt, LessonVariant } from "../../lib/learningPath/types";
import { useAvatarSession } from "../../lib/liveAvatar/useAvatarSession";
import { warmAvatar } from "../../lib/liveAvatar/session";
import { LessonCoach } from "../../lib/learningPath/coaches";
import { logLessonStarted, logLessonAttemptEnd, logLessonInterrupted, logAvatarSessionRequested, logAvatarSessionReady, logAvatarSessionFailed, logAvatarSessionStopped, logAvatarFallback } from "../../lib/analytics";
import { O, PrimaryCta } from "../../components/onbUi";

export const WELCOME_TALK_LESSON_ID = "C00-L02";
const FLOW = "onboarding_v3";
const HINT_MAX_MS = 45000; // la bulle d'aide disparaît d'elle-même si la première réponse tarde
const HINT_BOTTOM = 108; // juste au-dessus du micro : libellé (≈ 20) + halo du micro (76) + marges ; à ajuster ici si besoin

type Phase = "loading" | "error" | "conversation" | "validating";

export default function WelcomeTalkScreen({ coach, level, speechRate, onDone, onBack }: {
  coach: LessonCoach;
  level: string;
  speechRate: number;
  onDone: (result: AttemptResult, end: ConversationEnd | null) => void;
  onBack: () => void;
}) {
  const [phase, setPhase] = useState<Phase>("loading");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [attempt, setAttempt] = useState<LessonAttempt | null>(null);
  const [variant, setVariant] = useState<LessonVariant | null>(null);
  const [turns, setTurns] = useState<AttemptTurn[]>([]);
  const [hint, setHint] = useState(false); // bulle « Appuie sur le micro et dis "Hello" »
  const endRef = useRef<ConversationEnd | null>(null);
  const startedAtRef = useRef(0);
  const finalizeRef = useRef<Promise<AttemptResult> | null>(null);
  const bounce = useRef(new Animated.Value(0)).current;

  const ctx = () => ({ lessonId: WELCOME_TALK_LESSON_ID, attemptId: attempt?.id ?? "", coachId: coach.id, mode: "unknown" as const });
  const avatar = useAvatarSession({
    attemptId: attempt?.id ?? null,
    coachId: coach.id,
    onRequested: () => logAvatarSessionRequested(ctx()),
    onReady: (ms) => logAvatarSessionReady(ctx(), ms),
    onFailed: (r) => logAvatarSessionFailed(ctx(), r),
    onFallback: (r) => logAvatarFallback(ctx(), r),
    onStopped: (r, s) => logAvatarSessionStopped(ctx(), r, s),
  });
  const lessonCtx = () => ({ lessonId: WELCOME_TALK_LESSON_ID, attemptId: attempt?.id ?? "", contentVersion: variant?.contentVersion ?? 0, level: variant?.practiceLevel ?? "", flowVersion: FLOW });

  useEffect(() => {
    let cancelled = false;
    warmAvatar(); warmLessonTurn(); warmFinalizeAttempt();
    (async () => {
      try {
        const r = await startOrResumeLesson(WELCOME_TALK_LESSON_ID, { voice: coach.voice, isFirstLesson: true });
        if (cancelled) return;
        setAttempt(r.attempt); setVariant(r.variant); setTurns(r.turns);
        if (r.resumed && (r.attempt.state === "validating" || r.attempt.state === "evaluating")) { runFinalize(r.attempt.id); return; }
        startedAtRef.current = Date.now();
        avatar.start(r.attempt.id, coach.id);
        setHint(r.turns.length === 0); // pas de bulle si la conversation est reprise en cours de route
        setPhase("conversation");
        if (!r.resumed) logLessonStarted({ lessonId: WELCOME_TALK_LESSON_ID, attemptId: r.attempt.id, contentVersion: r.variant.contentVersion, level: r.variant.practiceLevel, flowVersion: FLOW });
      } catch (e: any) {
        const code = lessonStartError(e);
        setErrorMsg(code === "lesson_unavailable" ? "La première conversation n'est pas disponible pour l'instant." : "Impossible de lancer la conversation. Vérifie ta connexion et réessaie.");
        setPhase("error");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Bulle d'aide : léger rebond, et disparition automatique au bout d'un moment
  useEffect(() => {
    if (!hint) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(bounce, { toValue: 1, duration: 550, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(bounce, { toValue: 0, duration: 550, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    const id = setTimeout(() => setHint(false), HINT_MAX_MS);
    return () => { loop.stop(); clearTimeout(id); };
  }, [hint]);

  const startFinalize = (attemptId: string) => {
    if (!finalizeRef.current) { finalizeRef.current = finalizeAttempt(attemptId); finalizeRef.current.catch(() => { finalizeRef.current = null; }); }
    return finalizeRef.current;
  };
  const runFinalize = async (attemptId: string) => {
    avatar.stop("USER_CLOSED");
    setHint(false);
    setPhase("validating");
    try {
      const r = await startFinalize(attemptId);
      const active = startedAtRef.current ? (Date.now() - startedAtRef.current) / 1000 : 0;
      logLessonAttemptEnd(lessonCtx(), r.kind, endRef.current?.turns ?? turns.length, active, endRef.current?.coachingUsed ?? false);
      onDone(r, endRef.current);
    } catch (e) {
      console.warn("finalizeAttempt (première conversation) échoué:", e);
      setErrorMsg("Le bilan n'a pas pu être calculé. Vérifie ta connexion et réessaie."); setPhase("error");
    }
  };

  if (phase === "loading" || phase === "error") {
    return (
      <View style={st.center}>
        <StatusBar style="dark" />
        <Image source={coach.poster} style={st.poster} resizeMode="cover" />
        {phase === "loading" ? (
          <>
            <ActivityIndicator color={O.primary} style={{ marginTop: 18 }} />
            <Text style={st.loading}>{coach.displayName} arrive…</Text>
          </>
        ) : (
          <>
            <Text style={st.error}>{errorMsg}</Text>
            <PrimaryCta label={attempt ? "Réessayer" : "Retour"} onPress={() => (attempt ? runFinalize(attempt.id) : onBack())} style={{ alignSelf: "stretch", marginTop: 18 }} />
          </>
        )}
      </View>
    );
  }

  if (!attempt || !variant) return null;
  return (
    <View style={{ flex: 1, backgroundColor: O.bg }}>
      <StatusBar style="dark" />
      <LessonConversation
        key={attempt.id}
        attemptId={attempt.id}
        variant={variant}
        level={level}
        initialTurns={turns}
        initialCovered={attempt.coveredCriteria ?? []}
        initialRetry={attempt.state === "coaching_retry"}
        voice={coach.voice}
        speakingRate={speechRate}
        validating={phase === "validating"}
        avatar={avatar}
        coachId={coach.id}
        openingOverride={attempt.briefingEn || undefined}
        firstQuestion={attempt.firstQuestionEn || undefined}
        onClosingStarted={() => startFinalize(attempt.id)}
        onObjectiveCovered={() => setHint(false)}
        onCoachingShown={() => setHint(false)}
        onCompleted={(end) => { endRef.current = end; runFinalize(attempt.id); }}
        onBack={(coveredCount, turn) => { avatar.stop("USER_CLOSED"); logLessonInterrupted(lessonCtx(), attempt.state, coveredCount, turn); onBack(); }}
      />
      {/* Bulle d'aide au-dessus du micro : ne capte aucun appui, le micro reste utilisable dessous */}
      {hint && phase === "conversation" ? (
        <Animated.View pointerEvents="none" style={[st.hintWrap, { bottom: HINT_BOTTOM, transform: [{ translateY: bounce.interpolate({ inputRange: [0, 1], outputRange: [0, 8] }) }] }]} accessibilityRole="text" accessibilityLabel="Appuie sur le micro et dis Hello">
          <View style={st.hintBubble}>
            <Text style={st.hintText}>Appuie sur le micro{"\n"}et dis <Text style={{ color: O.primary }}>« Hello »</Text></Text>
          </View>
          <View style={st.hintArrow} />
        </Animated.View>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  center: { flex: 1, backgroundColor: O.bg, alignItems: "center", justifyContent: "center", padding: 32 },
  poster: { width: 120, height: 120, borderRadius: 60 },
  loading: { color: O.muted, fontSize: 15, fontWeight: "700", marginTop: 12 },
  error: { color: O.ink, fontSize: 16, lineHeight: 24, textAlign: "center", marginTop: 18 },
  hintWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  hintBubble: { backgroundColor: O.navy, borderRadius: 18, paddingVertical: 12, paddingHorizontal: 18, shadowColor: "#000", shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
  hintText: { color: "#fff", fontSize: 16, lineHeight: 22, fontWeight: "800", textAlign: "center" },
  hintArrow: { width: 0, height: 0, borderLeftWidth: 10, borderRightWidth: 10, borderTopWidth: 12, borderLeftColor: "transparent", borderRightColor: "transparent", borderTopColor: O.navy, marginTop: -1 },
});
