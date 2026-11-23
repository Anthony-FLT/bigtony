// Suivi des events produit (Firebase Analytics) — usage pendant l'essai freemium,
// atterrissages sur le paywall (avec leur source), et conversion.
import { getAnalytics, logEvent, setUserProperty } from "@react-native-firebase/analytics";
import { initTikTok, tiktokEvent } from "./tiktok";

const analyticsInstance = getAnalytics();
initTikTok(); // suivi des campagnes TikTok (installation, inscription, abonnement) — voir lib/tiktok.ts

export type PaywallSource =
  | "scenarios"
  | "custom_scene"
  | "daily_conversation"
  | "daily_hub"
  | "labo_add_word"
  | "welcome_already_used"
  | "daily_expression_favorite"
  | "gift"
  | "learning_path_after_lesson_1" // bilan de la première leçon du parcours (CTA « Débloquer ma prochaine leçon »)
  | "learning_path_map" // carte du parcours : leçon publiée mais réservée à l'abonnement
  | "daily_talk" // point du jour : une session gratuite par semaine, puis abonnement
  | "onboarding_after_coffee" // onboarding v2 : première offre, après la conversation café
  | "news_discussion" // actu du jour : « En discuter avec ton coach » (réservé aux abonnés)
  | "onboarding_plan"; // onboarding B (quiz) : offre affichée après « Ton parcours est prêt »

export type ExerciseType = "reading" | "translation" | "listening";
export type PlanId = "monthly" | "yearly";

function log(name: string, params?: Record<string, any>) {
  try {
    logEvent(analyticsInstance, name, params);
  } catch (e) {
    console.warn(`analytics ${name} échoué:`, e);
  }
}

export function logOnboardingComplete() { log("onboarding_complete"); tiktokEvent("Registration"); }
// Onboarding v2 (maquettes du 29/10)
// Test A/B de l'onboarding (lib/onboardingVariant.ts) : la version reçue et la façon dont elle a été attribuée
// (random = tirage au sort, forced = imposée par config/onboarding, default = réglage illisible) deviennent des propriétés de l'utilisateur
export function setOnboardingVariant(variant: "A" | "B", assignment: "forced" | "random" | "default") {
  try {
    setUserProperty(analyticsInstance, "onboarding_variant", variant).catch(() => {});
    setUserProperty(analyticsInstance, "onboarding_assignment", assignment).catch(() => {});
  } catch (e) { console.warn("analytics onboarding_variant échoué:", e); }
  log("onboarding_variant_assigned", { variant, assignment });
}
// Onboarding B : un événement par écran affiché (step = A1, A2… H3), et un par réponse donnée
export function logOnbStep(step: string) { log("onb_step", { onboarding_version: 3, step }); }
export function logOnbAnswer(step: string, value: string) { log("onb_answer", { onboarding_version: 3, step, value: value.slice(0, 90) }); }
export function logOnboardingStepViewed(stepId: string) { log("onboarding_step_viewed", { onboarding_version: 2, step_id: stepId }); }
export function logOnboardingStepCompleted(stepId: string, extra?: Record<string, string>) { log("onboarding_step_completed", { onboarding_version: 2, step_id: stepId, ...(extra ?? {}) }); }
export function logCoachPreviewPlayed(coachId: string) { log("coach_preview_played", { coach_id: coachId }); }
export function logSourcePromptViewed() { log("source_prompt_viewed"); }
export function logSourceAnswered(source: string) { log("source_answered", { source }); }
export function logSourceSkipped() { log("source_skipped"); }
export function logOnboardingTestSkipped() { log("onboarding_test_skipped"); }

export function logWelcomeConversationStart() { log("welcome_conversation_start"); }
export function logWelcomeConversationAbandon() { log("welcome_conversation_abandon"); }
export function logWelcomeConversationComplete() { log("welcome_conversation_complete"); tiktokEvent("CompleteTutorial"); }

export function logTrialExerciseStart(type: ExerciseType) { log("trial_exercise_start", { type }); }

export function logGiftRevealShown() { log("gift_reveal_shown"); }
export function logGiftDeclined() { log("gift_declined"); }

export function logHubCompleteShown() { log("hub_complete_shown"); }
export function logRatingShown() { log("rating_shown"); }
export function logRatingSubmitted(stars: number) { log("rating_submitted", { stars }); }
export function logStoreReviewOpened() { log("store_review_opened"); }

export function logPaywallShown(source: PaywallSource) { log("paywall_shown", { source }); }
export function logPaywallDismissed(source?: PaywallSource) { log("paywall_dismissed", source ? { source } : undefined); }

// Paramètres communs aux events d'achat (Firebase limite les valeurs texte à 100 caractères)
export type PurchaseExtra = {
  gift?: boolean; // achat fait via l'offre cadeau
  offerId?: string; // option d'abonnement achetée (ex. "yearly:cadeau-50")
  sandbox?: boolean; // achat de test (compte testeur de licence), lu depuis RevenueCat
  errorCode?: string; // code d'erreur RevenueCat (ex. PURCHASE_INVALID_ERROR)
  errorDetail?: string; // message détaillé renvoyé par Google Play
};

const cut = (s: string) => String(s).slice(0, 100);

function purchaseParams(plan: PlanId, extra?: PurchaseExtra) {
  const p: Record<string, any> = { plan, gift: extra?.gift ? 1 : 0 };
  if (extra?.offerId) p.offer_id = cut(extra.offerId);
  if (extra?.sandbox !== undefined) p.sandbox = extra.sandbox ? 1 : 0;
  if (extra?.errorCode) p.error_code = cut(extra.errorCode);
  if (extra?.errorDetail) p.error_detail = cut(extra.errorDetail);
  return p;
}

export function logPurchaseStart(plan: PlanId, extra?: PurchaseExtra) { log("purchase_start", purchaseParams(plan, extra)); }
export function logPurchaseComplete(plan: PlanId, extra?: PurchaseExtra) {
  log("purchase_complete", purchaseParams(plan, extra));
  if (!extra?.sandbox) tiktokEvent("Subscribe"); // pas les achats de test
}
export function logPurchaseFailed(plan: PlanId, reason?: string, extra?: PurchaseExtra) {
  log("purchase_failed", { ...purchaseParams(plan, extra), reason: cut(reason ?? "unknown") });
}
// Raison donnée par l'utilisateur après avoir fermé la feuille Google Play (micro-question, une fois par utilisateur)
export type CancelReason = "price" | "try_more" | "not_now" | "other";
export function logPurchaseCancelReason(reason: CancelReason, plan: PlanId, gift: boolean) {
  log("purchase_cancel_reason", { reason, plan, gift: gift ? 1 : 0 });
}
export function logPurchaseRestored() { log("purchase_restored"); }
// ---- Parcours d'apprentissage (leçons) — jamais de texte de conversation ni d'audio dans les events ----
type LessonCtx = { lessonId: string; attemptId: string; contentVersion: number; level: string; flowVersion: string };
export function logLessonMissionShown(c: LessonCtx) { log("lesson_mission_shown", c); }
export function logLessonStarted(c: LessonCtx) { log("lesson_started", c); }
export function logLessonObjectiveCovered(c: LessonCtx, criterionId: string, turn: number, support: string) {
  log("lesson_objective_covered", { ...c, criterion_id: cut(criterionId), turn, support });
}
export function logLessonCoachingShown(c: LessonCtx, requiresRetry: boolean) { log("lesson_coaching_shown", { ...c, requires_retry: requiresRetry ? 1 : 0 }); }
export function logLessonCoachingRetryDone(c: LessonCtx, covered: boolean) { log("lesson_coaching_retry_done", { ...c, covered: covered ? 1 : 0 }); }
export function logLessonAttemptEnd(c: LessonCtx, kind: string, turns: number, activeSeconds: number, supportUsed: boolean) {
  log("lesson_attempt_end", { ...c, kind, turns, active_seconds: Math.round(activeSeconds), support_used: supportUsed ? 1 : 0 });
}
export function logLessonInterrupted(c: LessonCtx, lastState: string, coveredCount: number, turn: number) {
  log("lesson_interrupted", { ...c, last_state: lastState, covered_count: coveredCount, turn });
}
export function logLessonNextClick(c: LessonCtx, destination: "lesson" | "paywall") { log("lesson_next_click", { ...c, destination }); }

// ---- Coach vidéo (LiveAvatar) — espace de noms séparé, aucun contenu sensible ----
type AvatarCtx = { lessonId: string; attemptId: string; coachId: string; mode: "sandbox" | "live" | "unknown" };
export function logAvatarSessionRequested(c: AvatarCtx) { log("avatar_session_requested", c); }
export function logAvatarSessionReady(c: AvatarCtx, connectMs: number) { log("avatar_session_ready", { ...c, connect_ms: Math.round(connectMs) }); }
export function logAvatarSessionFailed(c: AvatarCtx, reason: string) { log("avatar_session_failed", { ...c, reason: cut(reason) }); }
export function logAvatarSessionStopped(c: AvatarCtx, reason: string, seconds: number) { log("avatar_session_stopped", { ...c, reason: cut(reason), seconds: Math.round(seconds) }); }
export function logAvatarFallback(c: AvatarCtx, reason: string) { log("avatar_fallback", { ...c, reason: cut(reason) }); }
export function logAvatarInterrupted(c: AvatarCtx) { log("avatar_interrupted", c); }

// ---- Le point du jour (discussion quotidienne) ----
type DailyCtx = { sessionId: string; regime: string; coachId: string };
export function logDailyTalkStart(c: DailyCtx, resumed: boolean) { log("daily_talk_start", { ...c, resumed: resumed ? 1 : 0 }); }
export function logDailyTalkTurn(c: DailyCtx, turn: number, modality: "voice" | "text") { log("daily_talk_turn", { ...c, turn, modality }); }
export function logDailyTalkReuseOk(c: DailyCtx, turn: number) { log("daily_talk_reuse_ok", { ...c, turn }); }
export function logDailyTalkEnd(c: DailyCtx, turns: number, coaching: boolean, reused: number) { log("daily_talk_end", { ...c, turns, coaching: coaching ? 1 : 0, reused }); }
export function logDailyTalkLocked() { log("daily_talk_locked", {}); }

// ---- L'actu du jour (lecture, quiz, discussion) — jamais le texte de l'actu ni les réponses dans les events ----
type NewsCtx = { news_id: string; rubrique: string; level: string; position: number };
export function logNewsCarouselShown(date: string, count: number) { log("news_carousel_shown", { date, count }); }
export function logNewsOpened(c: NewsCtx) { log("news_opened", c); }
export function logNewsAudioPlayed(c: NewsCtx) { log("news_audio_played", c); }
export function logNewsWordTapped(c: NewsCtx) { log("news_word_tapped", c); }
export function logNewsQuizStarted(c: NewsCtx) { log("news_quiz_started", c); }
export function logNewsQuizDone(c: NewsCtx, score: number, total: number) { log("news_quiz_done", { ...c, score, total }); }
export function logNewsDiscussClick(c: NewsCtx, destination: "discussion" | "paywall") { log("news_discuss_click", { ...c, destination }); }
export function logNewsDiscussionStarted(c: NewsCtx, resumed: boolean) { log("news_discussion_started", { ...c, resumed: resumed ? 1 : 0 }); }
export function logNewsDiscussionEnd(c: NewsCtx, kind: string, turns: number, activeSeconds: number) {
  log("news_discussion_end", { ...c, kind, turns, active_seconds: Math.round(activeSeconds) });
}
export function logNewsDiscussionInterrupted(c: NewsCtx, coveredCount: number, turn: number) { log("news_discussion_interrupted", { ...c, covered_count: coveredCount, turn }); }
