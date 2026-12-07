// PaywallScreen — version épurée (décembre) : croix, titre, montant facturé sous le titre, déroulé de l'essai, deux formules
// (l'annuelle affichée au mois), bouton, mentions. Les formules et le bouton restent fixés en bas de l'écran.
// Un seul composant pour tous les contextes. Logique RevenueCat inchangée (offres, essai réel, cadeau, achat, restauration).
import { useEffect, useRef, useState } from "react";
import { View, Text, Pressable, StyleSheet, ScrollView, ActivityIndicator, Alert, Animated, Linking, Switch, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Notifications from "expo-notifications";
import Purchases, { PurchasesPackage } from "react-native-purchases";
import { configurePurchases } from "../lib/purchases";
import { ENTITLEMENT_ID } from "../lib/entitlement";
import { findGiftOption } from "../lib/giftOffer";
import { logPurchaseStart, logPurchaseComplete, logPurchaseFailed, logPurchaseRestored, logPaywallDismissed, logPurchaseCancelReason, CancelReason } from "../lib/analytics";
import { loadProfile } from "../lib/profile";
import { coachForVoice, LessonCoach } from "../lib/learningPath/coaches";
import { O, OnbIcon } from "../components/onbUi";

type PlanId = "monthly" | "yearly";
export type PaywallContext = "after_coffee" | "after_presentation" | "news_discussion"; // news_discussion : ouvert depuis « En discuter avec ton coach » (actu du jour)

// Prix de secours si le store est injoignable (affichage seulement, l'achat exige le vrai package)
const FALLBACK = { monthly: "9,99 €", yearly: "49,99 €" };
// Pages légales (mêmes liens que les paramètres)
const TERMS_URL = "https://erbol-1307.web.app/cgu.html";
const PRIVACY_URL = "https://erbol-1307.web.app/confidentialite.html";
const STORE_NAME = Platform.OS === "ios" ? "l'App Store" : "Google Play";

// Micro-question après une annulation sur l'écran de paiement du store (une seule fois par appareil)
const CANCEL_ASKED_KEY = "declic.cancelReasonAsked";
const CANCEL_REASONS: { key: CancelReason; label: string }[] = [
  { key: "price", label: "C'est trop cher pour moi" },
  { key: "try_more", label: "Je veux d'abord essayer plus" },
  { key: "not_now", label: "Je ne veux pas m'abonner maintenant" },
  { key: "other", label: "Autre chose" },
];

// Rappel promis dans le déroulé de l'essai : notification 2 jours avant la fin, à 10 h
async function scheduleTrialReminder(trialDays: number) {
  try {
    const perm = await Notifications.requestPermissionsAsync();
    if (!perm.granted) return;
    const inDays = Math.max(1, trialDays - 2);
    const date = new Date(Date.now() + inDays * 24 * 60 * 60 * 1000);
    date.setHours(10, 0, 0, 0);
    await Notifications.scheduleNotificationAsync({
      identifier: "trial-reminder",
      content: { title: "Ton essai se termine dans 2 jours", body: `Tu peux continuer, ou résilier depuis ${STORE_NAME} avant la facturation.` },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date },
    });
  } catch (e) { console.warn("Rappel d'essai non programmé:", e); }
}

// — Détection de l'essai gratuit, sans rien écrire en dur —
// Offre de lancement du produit côté iOS. Le SDK RevenueCat l'expose sous « introPrice » (l'ancien nom lu ici, « introductoryPrice », n'existe pas :
// l'essai n'était donc jamais détecté sur iPhone).
const storeIntro = (product: any) => product?.introPrice ?? product?.introductoryPrice ?? null;
function periodUnitToDays(n: any, unit: any): number | null {
  const num = typeof n === "number" ? n : parseInt(n, 10);
  if (!num || !unit) return null;
  const u = String(unit).toUpperCase();
  if (u.startsWith("DAY")) return num;
  if (u.startsWith("WEEK")) return num * 7;
  if (u.startsWith("MONTH")) return num * 30;
  if (u.startsWith("YEAR")) return num * 365;
  return null;
}

function iso8601ToDays(iso: any): number | null {
  if (!iso || typeof iso !== "string") return null;
  const m = iso.match(/^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?$/);
  if (!m) return null;
  const y = parseInt(m[1] || "0", 10);
  const mo = parseInt(m[2] || "0", 10);
  const w = parseInt(m[3] || "0", 10);
  const d = parseInt(m[4] || "0", 10);
  const days = y * 365 + mo * 30 + w * 7 + d;
  return days > 0 ? days : null;
}

// Prix d'appel du mensuel (ex. 4,99 € le 1er mois) : phase payante située avant le prix de base, sur 1 mois.
// Android : phases de prix des subscriptionOptions. iOS : offre de lancement « pay as you go » (product.introPrice, prix > 0).
function introPriceFor(pkg: PurchasesPackage | null): { priceString: string; micros: number } | null {
  const product: any = pkg?.product;
  const ios = storeIntro(product);
  if (ios && Number(ios.price ?? 0) > 0) {
    const days = periodUnitToDays(ios.periodNumberOfUnits, ios.periodUnit) ?? iso8601ToDays(ios.period);
    if (days === 30 && Number(ios.cycles ?? 1) === 1) return { priceString: ios.priceString ?? `${Number(ios.price).toFixed(2).replace(".", ",")} €`, micros: Math.round(Number(ios.price) * 1_000_000) };
  }
  const opts = product?.subscriptionOptions;
  if (!Array.isArray(opts)) return null;
  for (const o of opts) {
    if (Array.isArray(o?.tags) && o.tags.includes("rc-ignore-offer")) continue;
    const phases: any[] = o?.pricingPhases ?? [];
    if (phases.length < 2) continue;
    const intro = phases.slice(0, -1).find((ph) => Number(ph?.price?.amountMicros ?? 0) > 0);
    if (!intro) continue;
    const bp = intro.billingPeriod;
    const days = iso8601ToDays(typeof bp === "string" ? bp : bp?.iso8601) ?? periodUnitToDays(bp?.value, bp?.unit);
    if (days !== 30 || Number(intro.billingCycleCount ?? 1) > 1) continue;
    const micros = Number(intro.price.amountMicros);
    return { priceString: intro.price.formatted ?? `${(micros / 1_000_000).toFixed(2).replace(".", ",")} €`, micros };
  }
  return null;
}

// Nombre de jours d'essai gratuit disponible pour ce package (ou null si aucun).
function trialDaysFor(pkg: PurchasesPackage | null): number | null {
  if (!pkg) return null;
  const product: any = pkg.product;
  const intro = storeIntro(product);
  if (intro && (intro.price === 0 || intro.amountMicros === 0 || intro.priceString === "0")) {
    const d = periodUnitToDays(intro.periodNumberOfUnits, intro.periodUnit) ?? iso8601ToDays(intro.period);
    if (d) return d;
  }
  const opts = product?.subscriptionOptions;
  if (Array.isArray(opts)) {
    for (const o of opts) {
      const phases = o?.pricingPhases ?? [];
      const free = phases.find((ph: any) => { const micros = ph?.price?.amountMicros; return micros === 0 || micros === "0"; });
      if (free) {
        const bp = free.billingPeriod;
        const d = iso8601ToDays(typeof bp === "string" ? bp : bp?.iso8601) ?? periodUnitToDays(bp?.value, bp?.unit);
        if (d) return d;
      }
    }
  }
  return null;
}

export default function PaywallScreen({
  onClose,
  dismissable = true,
  onPurchased,
  closeDelayMs = 0,
  context,
  planLabel,
  giftOfferId,
  giftExpiresAt,
  freeLessonLink = false,
}: {
  onClose: () => void;
  dismissable?: boolean;
  onPurchased: () => void;
  closeDelayMs?: number; // la croix n'apparaît qu'après ce délai
  context?: PaywallContext; // news_discussion : titre sur les actus ; les autres valeurs sont conservées pour compatibilité
  planLabel?: string; // conservé pour compatibilité (plus affiché)
  giftOfferId?: string; // offre Play « developer determined » (ex. "cadeau-50") : mode cadeau, annuel seul
  giftExpiresAt?: number; // fin de l'offre cadeau (timestamp ms)
  freeLessonLink?: boolean; // offre de fin d'onboarding uniquement : lien « Commencer ma leçon offerte » sous le bouton
}) {
  const insets = useSafeAreaInsets();
  const [selected, setSelected] = useState<PlanId>("yearly");
  const [pkgs, setPkgs] = useState<Record<PlanId, PurchasesPackage | null>>({ monthly: null, yearly: null });
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [coach, setCoach] = useState<LessonCoach>(() => coachForVoice(null));
  const [profileReady, setProfileReady] = useState(false);
  const [remindTrial, setRemindTrial] = useState(true);
  const [cancelAsk, setCancelAsk] = useState<{ plan: PlanId; gift: boolean } | null>(null);
  // iOS : produits dont l'offre de lancement (essai gratuit) n'est plus disponible pour ce compte (déjà utilisée)
  const [introUsed, setIntroUsed] = useState<Record<string, boolean>>({});

  // Coach (son prénom sert au titre de l'offre ouverte depuis une actu)
  useEffect(() => {
    loadProfile().then((p) => setCoach(coachForVoice(p?.voice))).catch(() => {}).finally(() => setProfileReady(true));
  }, []);

  useEffect(() => {
    if (!giftExpiresAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [giftExpiresAt]);

  const [canClose, setCanClose] = useState(closeDelayMs <= 0);
  const closeOpacity = useRef(new Animated.Value(closeDelayMs <= 0 ? 1 : 0)).current;
  useEffect(() => {
    if (closeDelayMs <= 0) return;
    const t = setTimeout(() => { setCanClose(true); Animated.timing(closeOpacity, { toValue: 1, duration: 350, useNativeDriver: true }).start(); }, closeDelayMs);
    return () => clearTimeout(t);
  }, [closeDelayMs, closeOpacity]);

  useEffect(() => {
    const timeout = setTimeout(() => setLoaded(true), 5000);
    (async () => {
      try {
        configurePurchases();
        const offerings = await Purchases.getOfferings();
        const av = offerings.current?.availablePackages ?? [];
        const find = (t: string) => av.find((p) => p.packageType === t) ?? null;
        const found = { yearly: find("ANNUAL"), monthly: find("MONTHLY") };
        // iOS : le store renvoie l'essai même à quelqu'un qui l'a déjà utilisé ; on le masque dans ce cas.
        // (Android : Google Play ne renvoie que les offres auxquelles le compte a droit.)
        let res: any = null;
        if (Platform.OS === "ios") {
          try {
            const ids = [found.yearly, found.monthly].filter((p): p is PurchasesPackage => !!p).map((p) => p.product.identifier);
            res = ids.length ? await Purchases.checkTrialOrIntroductoryPriceEligibility(ids) : {};
            const INELIGIBLE = (Purchases as any).INTRO_ELIGIBILITY_STATUS?.INTRO_ELIGIBILITY_STATUS_INELIGIBLE ?? 1;
            const used: Record<string, boolean> = {};
            for (const id of ids) if (res?.[id]?.status === INELIGIBLE) used[id] = true;
            setIntroUsed(used);
          } catch (e) { console.warn("Éligibilité à l'essai non vérifiée:", e); }
        }
        // Diagnostic (build de dev uniquement) : ce que le store renvoie pour chaque formule
        if (__DEV__) {
          for (const p of [found.yearly, found.monthly]) {
            if (!p) continue;
            const pr: any = p.product;
            console.log("[OFFRE]", Platform.OS, pr.identifier, pr.priceString, "| introPrice =", JSON.stringify(pr.introPrice ?? null), "| éligibilité =", JSON.stringify(res?.[pr.identifier] ?? null), "| essai détecté =", trialDaysFor(p));
          }
          if (!found.yearly && !found.monthly) console.log("[OFFRE] aucune formule renvoyée par le store, offres disponibles :", av.length);
        }
        setPkgs(found);
      } catch (e) {
        console.warn("getOfferings échoué:", e);
      } finally {
        clearTimeout(timeout);
        setLoaded(true);
      }
    })();
    return () => clearTimeout(timeout);
  }, []);

  const price = (id: PlanId) => pkgs[id]?.product.priceString ?? FALLBACK[id];
  const introOk = (pkg: PurchasesPackage | null) => !!pkg && !introUsed[pkg.product.identifier];
  const yearTrial = introOk(pkgs.yearly) ? trialDaysFor(pkgs.yearly) : null;
  const monthTrial = introOk(pkgs.monthly) ? trialDaysFor(pkgs.monthly) : null;
  const monthIntro = introOk(pkgs.monthly) ? introPriceFor(pkgs.monthly) : null;

  const numeric = (id: PlanId, fallback: number) => { const p: any = pkgs[id]?.product; return typeof p?.price === "number" ? p.price : fallback; };
  const currency = ((pkgs.yearly?.product as any)?.currencyCode as string) ?? "EUR";
  const money = (v: number) => {
    try { return v.toLocaleString("fr-FR", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    catch { return `${v.toFixed(2)} €`; }
  };
  const yearlyValue = numeric("yearly", 49.99);
  const monthlyValue = numeric("monthly", 9.99);
  // Formule annuelle ramenée au mois (calculée sur le prix du store), et économie par rapport au mensuel
  const yearlyPerMonth = money(yearlyValue / 12);
  const yearlySaving = monthlyValue > 0 ? Math.round((1 - yearlyValue / 12 / monthlyValue) * 100) : 0;

  // — Mode cadeau —
  const giftOption: any = giftOfferId ? findGiftOption(pkgs.yearly?.product, giftOfferId) : null;
  const giftPhase: any = giftOption ? giftOption.introPhase ?? giftOption.pricingPhases?.[0] ?? null : null;
  const giftMicros = Number(giftPhase?.price?.amountMicros ?? 0);
  const giftRemaining = giftExpiresAt ? giftExpiresAt - now : Infinity;
  const isGift = !!giftOption && giftMicros > 0 && giftRemaining > 0;
  const giftClock = Number.isFinite(giftRemaining)
    ? `${String(Math.floor(Math.max(0, giftRemaining) / 60000)).padStart(2, "0")}:${String(Math.floor((Math.max(0, giftRemaining) % 60000) / 1000)).padStart(2, "0")}`
    : "";
  const giftValue = giftMicros / 1_000_000;
  const giftPrice: string = giftPhase?.price?.formatted ?? money(giftValue);
  const giftDiscount = isGift ? Math.round((1 - giftValue / yearlyValue) * 100) : 0;

  const handleClose = () => { logPaywallDismissed(isGift ? "gift" : undefined); onClose(); };

  // Micro-question : posée une seule fois, après une annulation sur l'écran de paiement du store
  const maybeAskCancelReason = async (plan: PlanId, gift: boolean) => {
    try {
      if (!__DEV__ && (await AsyncStorage.getItem(CANCEL_ASKED_KEY))) return;
      AsyncStorage.setItem(CANCEL_ASKED_KEY, "1").catch(() => {});
      if (__DEV__) console.log("[OFFRE] micro-question affichée");
      setCancelAsk({ plan, gift });
    } catch {}
  };
  const answerCancelReason = (reason: CancelReason) => {
    if (!cancelAsk) return;
    logPurchaseCancelReason(reason, cancelAsk.plan, cancelAsk.gift);
    setCancelAsk(null);
  };

  const buy = async () => {
    const pkg = pkgs[selected];
    if (!pkg) { Alert.alert("Connexion au store impossible", "Vérifie ta connexion internet et réessaie dans un instant."); return; }
    setBusy(true);
    const offerId: string | undefined = isGift ? giftOption?.id : (pkg.product as any)?.defaultOption?.id;
    const base = { gift: isGift, offerId };
    logPurchaseStart(selected, base);
    try {
      const { customerInfo } = isGift ? await Purchases.purchaseSubscriptionOption(giftOption) : await Purchases.purchasePackage(pkg);
      const ent = customerInfo.entitlements.active[ENTITLEMENT_ID];
      if (ent) {
        logPurchaseComplete(selected, { ...base, sandbox: !!(ent as any).isSandbox });
        const trial = selected === "yearly" ? yearTrial : monthTrial;
        if (!isGift && trial && remindTrial) scheduleTrialReminder(trial);
        onPurchased();
      }
      else logPurchaseFailed(selected, "entitlement_inactive", base);
    } catch (e: any) {
      // Annulation par l'utilisateur sur l'écran de paiement : drapeau du SDK, ou à défaut son code d'erreur
      const cancelled = e?.userCancelled === true || String(e?.code) === "1" || /cancel/i.test(String(e?.readableErrorCode ?? ""));
      if (__DEV__) console.log("[OFFRE] achat interrompu | annulé =", cancelled, "| userCancelled =", e?.userCancelled, "| code =", e?.code, e?.readableErrorCode);
      logPurchaseFailed(selected, cancelled ? "user_cancelled" : (e.message ?? String(e)), {
        ...base, errorCode: e.readableErrorCode ?? (e.code !== undefined ? String(e.code) : undefined), errorDetail: e.underlyingErrorMessage,
      });
      if (cancelled) maybeAskCancelReason(selected, isGift);
      else Alert.alert("Achat impossible", e.message ?? String(e));
    } finally { setBusy(false); }
  };

  const restore = async () => {
    setBusy(true);
    try {
      const info = await Purchases.restorePurchases();
      if (info.entitlements.active[ENTITLEMENT_ID]) { logPurchaseRestored(); onPurchased(); }
      else Alert.alert("Aucun achat trouvé", `Aucun abonnement actif n'est associé à ton compte ${Platform.OS === "ios" ? "Apple" : "Google"}.`);
    } catch (e: any) { Alert.alert("Restauration impossible", e.message ?? String(e)); }
    finally { setBusy(false); }
  };

  const yearSel = isGift || selected === "yearly";
  const monthSel = selected === "monthly";
  const activeTrial = !isGift ? (selected === "yearly" ? yearTrial : monthTrial) : null;

  // Le titre annonce l'essai quand la formule choisie en a un (sauf offre ouverte depuis une actu, qui garde son titre)
  const trialTitle = !isGift && context !== "news_discussion" && !!activeTrial;
  const title = isGift ? `Ton cadeau : -${giftDiscount} % sur ta 1re année`
    : context === "news_discussion" ? `Raconte cette actu à ${coach.displayName}.`
    : trialTitle ? `${activeTrial} jours d'essai gratuit`
    : "Continue à prendre la parole.";

  // Montant réellement facturé, affiché sous le titre (les cartes des formules, elles, parlent au mois)
  const billedLine = isGift ? `${giftPrice} la 1re année, puis ${price("yearly")} par an`
    : selected === "yearly"
    ? (yearTrial ? `${trialTitle ? "" : `${yearTrial} jours offerts, `}puis ${price("yearly")} par an` : `${price("yearly")} par an`)
    : monthIntro ? `${monthIntro.priceString} le 1er mois, puis ${price("monthly")} par mois`
    : monthTrial ? `${trialTitle ? "" : `${monthTrial} jours offerts, `}puis ${price("monthly")} par mois`
    : `${price("monthly")} par mois, sans engagement`;

  const ctaLabel = isGift
    ? `Profiter de -${giftDiscount} %`
    : activeTrial ? "Commencer mon essai gratuit"
    : selected === "monthly" && monthIntro ? `Commencer à ${monthIntro.priceString}`
    : "S'abonner";

  const legalText = isGift
    ? `${giftPrice} pour la 1re année, puis ${price("yearly")}/an. Renouvellement automatique. Résiliable dans les réglages du store. Offre valable uniquement sur cet écran.`
    : selected === "yearly"
    ? yearTrial
      ? `0 € aujourd'hui. ${yearTrial} jours gratuits, puis ${price("yearly")} facturés par an. Renouvellement automatique. Résiliable dans les réglages du store.`
      : `${price("yearly")} facturés par an. Renouvellement automatique. Résiliable dans les réglages du store.`
    : monthIntro
    ? `${monthIntro.priceString} le premier mois, puis ${price("monthly")} par mois. Renouvellement automatique. Résiliable dans les réglages du store.`
    : `${price("monthly")} facturés par mois. Renouvellement automatique. Résiliable dans les réglages du store.`;

  return (
    <View style={styles.container}>
      {!loaded || !profileReady ? (
        <View style={styles.loading}><ActivityIndicator color={O.primary} size="large" /></View>
      ) : (
        <>
          {/* Haut de l'écran (défile sur les petits téléphones) : logo, titre, montant facturé, déroulé de l'essai */}
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: O.gutter, paddingTop: insets.top + 10, paddingBottom: 12 }} showsVerticalScrollIndicator={false}>
            <View style={styles.topRow}>
              {dismissable ? (
                <Animated.View style={{ opacity: closeOpacity }} pointerEvents={canClose ? "auto" : "none"}>
                  <Pressable onPress={handleClose} hitSlop={12} style={styles.close} accessibilityRole="button" accessibilityLabel="Fermer"><OnbIcon name="close" size={20} /></Pressable>
                </Animated.View>
              ) : <View style={{ height: 40 }} />}
            </View>
            {isGift && (
              <View style={styles.giftPill}><OnbIcon name="gift" size={14} tint={O.primary} /><Text style={styles.giftText}>Ton cadeau · expire dans {giftClock}</Text></View>
            )}

            <Text style={styles.h1}>{title}</Text>
            <Text style={styles.billed}>{billedLine}</Text>

            {activeTrial ? (
              // Essai gratuit réel (store) : déroulé + rappel avant la fin
              <View style={styles.trialCard}>
                {[
                  { icon: "check" as const, bg: O.mint, title: "Aujourd'hui", desc: "Accès complet, 0 € prélevé." },
                  { icon: "warning" as const, bg: "#FFE4CC", title: `Jour ${Math.max(1, activeTrial - 2)}`, desc: remindTrial ? "On te prévient par notification." : "Fin d'essai dans 2 jours." },
                  { icon: "sparkles" as const, bg: O.lavender, title: `Jour ${activeTrial}`, desc: "Début de l'abonnement, annulable avant." },
                ].map((s, i, arr) => (
                  <View key={s.title} style={styles.trialRow}>
                    <View style={{ alignItems: "center" }}>
                      <View style={[styles.trialIcon, { backgroundColor: s.bg }]}><OnbIcon name={s.icon} size={15} /></View>
                      {i < arr.length - 1 && <View style={styles.trialLine} />}
                    </View>
                    <View style={{ flex: 1, paddingBottom: i < arr.length - 1 ? 12 : 0 }}>
                      <Text style={styles.trialTitle}>{s.title}</Text>
                      <Text style={styles.trialDesc}>{s.desc}</Text>
                    </View>
                  </View>
                ))}
                <View style={styles.remindRow}>
                  <Text style={styles.remindText}>Préviens-moi avant la fin de l'essai</Text>
                  <Switch value={remindTrial} onValueChange={setRemindTrial} trackColor={{ true: O.primary, false: O.border }} thumbColor="#fff" />
                </View>
              </View>
            ) : (
              // Pas d'essai sur la formule choisie : l'essentiel de ce que l'abonnement ouvre
              <View style={styles.trialCard}>
                {(context === "news_discussion"
                  ? ["L'actu du jour à raconter à ton coach", "Un parcours adapté à ton objectif", "Des conseils sur tes propres phrases"]
                  : ["Un parcours adapté à ton objectif", "L'actu du jour à raconter à ton coach", "Des conseils sur tes propres phrases"]
                ).map((t, i) => (
                  <View key={t} style={[styles.benefitRow, i > 0 && { marginTop: 10 }]}><View style={styles.benefitCheck}><OnbIcon name="check" size={12} tint="#fff" /></View><Text style={styles.benefitText}>{t}</Text></View>
                ))}
              </View>
            )}
          </ScrollView>

          {/* Bas de l'écran, toujours visible : formules, bouton, mentions */}
          <View style={[styles.bottom, { paddingBottom: insets.bottom + 12 }]}>
            <Pressable onPress={() => setSelected("yearly")} style={[styles.plan, yearSel && styles.planSel]} accessibilityRole="radio" accessibilityState={{ checked: yearSel }}>
              <View style={{ flex: 1 }}>
                <View style={styles.planHead}>
                  <Text style={styles.planTitle}>Annuel</Text>
                  {!isGift && yearTrial ? <View style={styles.badge}><Text style={styles.badgeText}>ESSAI GRATUIT</Text></View> : null}
                </View>
                <View style={styles.planHead}>
                  <Text style={styles.planPrice}>{isGift ? `${giftPrice} la 1re année` : `${yearlyPerMonth} / mois`}</Text>
                  {!isGift && yearlySaving > 0 ? <Text style={styles.saving}>-{yearlySaving} %</Text> : null}
                </View>
              </View>
              <View style={[styles.radio, yearSel && styles.radioOn]}>{yearSel && <OnbIcon name="check" size={14} tint="#fff" />}</View>
            </Pressable>
            {!isGift && (
              <Pressable onPress={() => setSelected("monthly")} style={[styles.plan, monthSel && styles.planSel]} accessibilityRole="radio" accessibilityState={{ checked: monthSel }}>
                <View style={{ flex: 1 }}>
                  <View style={styles.planHead}>
                    <Text style={styles.planTitle}>Mensuel</Text>
                    {monthTrial ? <View style={styles.badge}><Text style={styles.badgeText}>ESSAI GRATUIT</Text></View> : null}
                  </View>
                  <Text style={styles.planPrice}>{price("monthly")} / mois{monthIntro ? ` · ${monthIntro.priceString} le 1er mois` : ""}</Text>
                </View>
                <View style={[styles.radio, monthSel && styles.radioOn]}>{monthSel && <OnbIcon name="check" size={14} tint="#fff" />}</View>
              </Pressable>
            )}

            <Text style={styles.reassure}>Annule quand tu veux</Text>
            <Pressable onPress={buy} disabled={busy} style={[styles.cta, busy && { opacity: 0.6 }]} accessibilityRole="button" accessibilityState={{ disabled: busy }}>
              {busy ? <ActivityIndicator color={O.ink} /> : <Text style={styles.ctaText}>{ctaLabel}</Text>}
            </Pressable>
            {freeLessonLink && dismissable ? (
              <Pressable onPress={handleClose} disabled={busy} hitSlop={6} style={styles.freeLesson} accessibilityRole="button">
                <Text style={styles.freeLessonText}>Commencer ma leçon offerte</Text>
              </Pressable>
            ) : null}
            <Text style={styles.legal}>{legalText}</Text>

            <View style={styles.linksRow}>
              <Pressable onPress={restore} disabled={busy} hitSlop={8}><Text style={styles.link}>Restaurer mes achats</Text></Pressable>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Pressable onPress={() => Linking.openURL(TERMS_URL)} hitSlop={8}><Text style={styles.link}>Conditions</Text></Pressable>
                <Text style={styles.link}>·</Text>
                <Pressable onPress={() => Linking.openURL(PRIVACY_URL)} hitSlop={8}><Text style={styles.link}>Confidentialité</Text></Pressable>
              </View>
            </View>
          </View>
        </>
      )}

      {/* Micro-question après annulation (une seule fois). Simple calque par-dessus l'offre, et non une fenêtre native :
          sur iPhone, une fenêtre ouverte pendant que l'écran de paiement se referme ne s'affiche pas. */}
      {cancelAsk !== null ? (
        <View style={styles.askOverlay} accessibilityViewIsModal>
          <View style={[styles.askCard, { paddingBottom: insets.bottom + 24 }]}>
            <Text style={styles.askTitle}>Qu'est-ce qui t'a fait hésiter ?</Text>
            <Text style={styles.askSub}>Une réponse, ça nous aide vraiment.</Text>
            {CANCEL_REASONS.map((r) => (
              <Pressable key={r.key} onPress={() => answerCancelReason(r.key)} style={styles.askChoice} accessibilityRole="button">
                <Text style={styles.askChoiceText}>{r.label}</Text>
              </Pressable>
            ))}
            <Pressable onPress={() => setCancelAsk(null)} hitSlop={8} style={{ alignSelf: "center", paddingTop: 12 }} accessibilityRole="button">
              <Text style={styles.askSkip}>Passer</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: O.bg },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end" },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  giftPill: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "center", backgroundColor: "#FFE4CC", borderRadius: 999, paddingVertical: 6, paddingHorizontal: 12, marginTop: 10 },
  giftText: { color: O.primary, fontSize: 13, fontWeight: "800" },
  h1: { fontSize: 26, fontWeight: "800", color: O.ink, letterSpacing: -0.5, lineHeight: 32, textAlign: "center", marginTop: 6 },
  // Montant facturé : l'information de prix la plus lisible de l'écran (exigence des stores)
  billed: { color: O.ink, fontSize: 17, lineHeight: 23, fontWeight: "700", textAlign: "center", marginTop: 6, paddingHorizontal: 10 },
  trialCard: { backgroundColor: O.surface, borderRadius: 18, padding: 14, marginTop: 16 },
  trialRow: { flexDirection: "row", gap: 12 },
  trialIcon: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
  trialLine: { width: 2, flex: 1, minHeight: 10, backgroundColor: O.border, marginVertical: 3 },
  trialTitle: { color: O.ink, fontSize: 14.5, fontWeight: "800" },
  trialDesc: { color: O.muted, fontSize: 13, lineHeight: 18, marginTop: 1 },
  remindRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: O.border, marginTop: 12, paddingTop: 10 },
  remindText: { flex: 1, color: O.ink, fontSize: 14.5, fontWeight: "700" },
  benefitRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  benefitCheck: { width: 20, height: 20, borderRadius: 10, backgroundColor: O.success, alignItems: "center", justifyContent: "center" },
  benefitText: { flex: 1, color: O.ink, fontSize: 14.5, fontWeight: "700" },
  bottom: { paddingHorizontal: O.gutter, paddingTop: 12, backgroundColor: O.bg, borderTopWidth: 1, borderTopColor: O.border },
  plan: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: O.surface, borderRadius: 18, paddingVertical: 12, paddingHorizontal: 16, borderWidth: 2, borderColor: "transparent", marginBottom: 8 },
  planSel: { borderColor: O.primary, backgroundColor: "#FFF7EE" },
  planHead: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
  planTitle: { color: O.ink, fontSize: 16.5, fontWeight: "800" },
  badge: { backgroundColor: O.navy, borderRadius: 7, paddingVertical: 3, paddingHorizontal: 7 },
  badgeText: { color: "#fff", fontSize: 10.5, fontWeight: "800", letterSpacing: 0.5 },
  planPrice: { color: O.muted, fontSize: 14.5, fontWeight: "700", marginTop: 3 },
  saving: { color: O.success, fontSize: 13, fontWeight: "800", marginTop: 3 },
  radio: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: O.border, alignItems: "center", justifyContent: "center" },
  radioOn: { backgroundColor: O.primary, borderColor: O.primary },
  reassure: { color: O.muted, fontSize: 13.5, fontWeight: "700", textAlign: "center", marginTop: 4 },
  cta: { backgroundColor: O.primary, borderRadius: O.radiusButton, minHeight: 56, alignItems: "center", justifyContent: "center", marginTop: 10 },
  ctaText: { color: O.ink, fontSize: 17, fontWeight: "800" },
  freeLesson: { alignSelf: "center", minHeight: 44, justifyContent: "center", paddingHorizontal: 12, marginTop: 2 },
  freeLessonText: { color: O.ink, fontSize: 15, fontWeight: "800", textDecorationLine: "underline" },
  legal: { color: O.muted, fontSize: 11, lineHeight: 15, textAlign: "center", marginTop: 8, paddingHorizontal: 6 },
  linksRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginTop: 10 },
  link: { color: O.muted, fontSize: 12.5, fontWeight: "700", textDecorationLine: "underline" },
  askOverlay: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 20, elevation: 20, backgroundColor: "rgba(22, 30, 58, 0.6)", justifyContent: "flex-end" },
  askCard: { backgroundColor: O.bg, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 22, paddingTop: 26 },
  askTitle: { fontSize: 21, fontWeight: "800", color: O.ink, textAlign: "center", letterSpacing: -0.3 },
  askSub: { fontSize: 14.5, fontWeight: "600", color: O.muted, textAlign: "center", marginTop: 6, marginBottom: 18 },
  askChoice: { backgroundColor: O.surface, borderRadius: 16, paddingVertical: 15, paddingHorizontal: 18, marginBottom: 10 },
  askChoiceText: { fontSize: 15, fontWeight: "800", color: O.ink },
  askSkip: { color: O.muted, fontSize: 14, fontWeight: "800" },
});