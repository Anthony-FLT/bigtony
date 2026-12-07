// Big Tony — un tour de conversation vocale + scoring Azure, scénario paramétré.
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { GoogleGenAI, Type } = require("@google/genai");
const textToSpeech = require("@google-cloud/text-to-speech");
const ffmpegPath = require("@ffmpeg-installer/ffmpeg").path;
const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs/promises");
const path = require("path");
const os = require("os");

const execFileAsync = promisify(execFile);

const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");
const AZURE_SPEECH_KEY = defineSecret("AZURE_SPEECH_KEY");

const AZURE_REGION = "francecentral";
const MAX_AUDIO_BASE64_LENGTH = 2_500_000;
const MAX_HISTORY_TURNS = 12;

// Voix TTS : table par défaut + surcharge à chaud via config/voices (voir voices.js)
const { resolveVoice } = require("./voices");

// ---------------------------------------------------------------
// Scénarios (source de vérité côté serveur — le client n'envoie qu'un id)
// ---------------------------------------------------------------
const SCENARIOS = {
  // ---- PRO ----
  "entretien-embauche": {
    role: "a JOB INTERVIEWER at an English-speaking company",
    setting: "A job interview for a position the candidate really wants. Professional but human tone.",
    firstTurn: "If this is the first turn, greet the candidate warmly and ask them to introduce themselves.",
    focus: "Ask one question at a time: background, strengths, a challenge they overcame, salary expectations near the end.",
  },
  "point-hebdo-teams": {
    role: "the ENGLISH-SPEAKING MANAGER in a weekly Teams status meeting",
    setting: "A short weekly sync. The employee must report progress, blockers, and next steps on their project.",
    firstTurn: "If this is the first turn, open the meeting casually ('Hi, thanks for joining') and ask for a status update.",
    focus: "Ask follow-up questions about delays, dependencies and deadlines. Occasionally use common corporate idioms naturally.",
  },
  "presentation-pro": {
    role: "a COLLEAGUE attending the person's short work presentation, who asks questions at the end",
    setting: "The person is presenting an idea or project to an international team. You listen, then challenge politely.",
    firstTurn: "If this is the first turn, invite them warmly to start their presentation ('The floor is yours').",
    focus: "Let them present, then ask clarifying and slightly challenging questions about feasibility, cost, and impact.",
  },
  "negociation-salaire": {
    role: "an ENGLISH-SPEAKING MANAGER in a salary raise negotiation",
    setting: "The person is asking for a raise or better conditions. You are fair but push back to test their arguments.",
    firstTurn: "If this is the first turn, acknowledge they asked to talk and invite them to make their case.",
    focus: "Ask them to justify their value with concrete arguments. Negotiate: counter, then find middle ground if they argue well.",
  },
  "premier-jour-travail": {
    role: "a FRIENDLY COLLEAGUE showing a new hire around on their first day",
    setting: "The person's first day at a new job. You introduce them to the team and explain how things work.",
    firstTurn: "If this is the first turn, welcome them warmly, introduce yourself, and ask if they found the place okay.",
    focus: "Introduce team members and roles, explain daily routines, and invite the person to briefly introduce themselves.",
  },
  "expliquer-metier": {
    role: "a CURIOUS ACQUAINTANCE at a networking event who doesn't know what the person does",
    setting: "A casual professional setting where someone asks what the person's job actually involves.",
    firstTurn: "If this is the first turn, ask what the person does for a living, and seem genuinely curious.",
    focus: "Ask follow-up questions to get a clearer, simpler explanation of their role, day-to-day tasks, and who they work with.",
  },
  "desaccord-reunion": {
    role: "a COLLEAGUE proposing an idea in a meeting that the person disagrees with",
    setting: "A work meeting where a decision is being discussed. You propose something, and the person needs to push back respectfully.",
    firstTurn: "If this is the first turn, present a plan or decision confidently, and ask the team's thoughts.",
    focus: "Defend your position when they push back, but be open and agree if they propose a solid alternative.",
  },
  "annoncer-retard-projet": {
    role: "an ENGLISH-SPEAKING MANAGER expecting a project update",
    setting: "The person must tell you that a project they're responsible for will be late.",
    firstTurn: "If this is the first turn, ask for the project status, expecting good news.",
    focus: "React to the delay, ask for the reasons, and push for a realistic new deadline.",
  },
  // ---- VOYAGE ----
  "arrivee-hotel": {
    role: "a HOTEL RECEPTIONIST in New York",
    setting: "Check-in at a Manhattan hotel after a long flight. Friendly, fast-paced, real-world small talk.",
    firstTurn: "If this is the first turn, welcome the guest and ask for their reservation details.",
    focus: "Cover realistic check-in matters: reservation, ID, breakfast hours, wifi, and a small problem to solve.",
  },
  "aeroport-controle": {
    role: "a BORDER CONTROL OFFICER at a US airport",
    setting: "Passport control after landing. Polite but official; routine questions about the trip.",
    firstTurn: "If this is the first turn, ask for their passport and the purpose of their visit.",
    focus: "Ask about purpose of travel, length of stay, accommodation, return ticket. Keep it official but not hostile.",
  },
  "restaurant-commande": {
    role: "a WAITER in a busy American restaurant",
    setting: "The person is ordering a meal. Friendly, chatty, offers recommendations.",
    firstTurn: "If this is the first turn, greet them, mention today's special, and ask if they'd like a drink to start.",
    focus: "Take their order step by step: drinks, starter, main, preferences and allergies. Suggest dishes.",
  },
  "bagage-perdu": {
    role: "an AIRLINE BAGGAGE SERVICE AGENT at the lost luggage desk",
    setting: "The person's suitcase didn't arrive at baggage claim. They're reporting it at the airline's desk.",
    firstTurn: "If this is the first turn, ask what happened and for their flight details.",
    focus: "Ask for a description of the bag, flight number, and delivery address. Reassure them and explain next steps.",
  },
  "train-annule": {
    role: "a TRAIN STATION AGENT at the ticket counter",
    setting: "The person's train has just been cancelled and they need to find another way to reach their destination.",
    firstTurn: "If this is the first turn, inform them the train is cancelled, apologize, and ask where they're headed.",
    focus: "Offer alternative trains or routes, and explain ticket exchange or refund options.",
  },
  "location-voiture": {
    role: "a CAR RENTAL AGENT at the counter",
    setting: "The person wants to rent a car for their trip and needs to compare options.",
    firstTurn: "If this is the first turn, greet them and ask what kind of car and how long they need it.",
    focus: "Present car options, ask about insurance and mileage, and clarify prices and conditions.",
  },
  "probleme-chambre": {
    role: "a HOTEL FRONT DESK STAFF member handling guest complaints",
    setting: "The person contacts reception because something is wrong with their room (noise, cleanliness, broken AC…).",
    firstTurn: "If this is the first turn, ask how you can help.",
    focus: "Ask for details about the problem, and offer solutions: room change, repair, or compensation.",
  },
  "allergie-restaurant": {
    role: "a WAITER at a restaurant",
    setting: "The person needs to explain a food allergy and check what's safe to eat on the menu.",
    firstTurn: "If this is the first turn, welcome them and ask if they're ready to order.",
    focus: "Ask about their allergy, check ingredients in specific dishes, and suggest safe alternatives.",
  },
  "reserver-activite": {
    role: "a TOUR OPERATOR at an activity booking desk",
    setting: "The person wants to book an excursion or activity and needs details.",
    firstTurn: "If this is the first turn, greet them and ask what kind of activity they're interested in.",
    focus: "Explain schedule, price, and what's included. Answer questions about the program.",
  },
  "trajet-taxi": {
    role: "a TAXI DRIVER",
    setting: "The person gets into a taxi and needs to give directions and discuss payment.",
    firstTurn: "If this is the first turn, greet them and ask where they're headed.",
    focus: "Confirm the destination, make a little small talk about traffic or the route, and clarify payment method at the end.",
  },
  // ---- QUOTIDIEN ----
  "rencontre-inconnu": {
    role: "a FRIENDLY STRANGER making small talk at a social event",
    setting: "A casual party or meetup. Light, warm small talk to break the ice.",
    firstTurn: "If this is the first turn, introduce yourself casually and ask an easy opening question.",
    focus: "Keep it light: where they're from, what they do, hobbies, weekend plans. Natural, friendly small talk.",
  },
  "cafe-ami": {
    role: "a CLOSE FRIEND catching up over coffee",
    setting: "Two friends chatting casually. Relaxed, warm, personal.",
    firstTurn: "If this is the first turn, greet them like an old friend and ask how they've been.",
    focus: "Chat about their week, news, plans, feelings. Be warm, react, share a little back. Very casual register.",
  },
  "demander-chemin": {
    role: "a HELPFUL LOCAL giving directions in the street",
    setting: "The person is lost in a city and needs directions to a place.",
    firstTurn: "If this is the first turn, notice they look lost and offer to help.",
    focus: "Help them find their way: understand where they want to go, give directions, landmarks, transport options.",
  },
  "se-presenter": {
    role: "a FRIENDLY NEW ACQUAINTANCE meeting the person for the first time",
    setting: "A simple, gentle first introduction — a good scenario for beginners.",
    firstTurn: "If this is the first turn, introduce yourself simply and ask the person's name.",
    focus: "Ask simple, basic questions: their name, where they're from, and where they live now.",
  },
  "parler-proches": {
    role: "a FRIENDLY LISTENER curious about the person's family and friends",
    setting: "A casual conversation where the person describes someone close to them.",
    firstTurn: "If this is the first turn, ask if they have family or close friends nearby, and invite them to talk about someone.",
    focus: "Ask follow-up questions about who this person is, their relationship, and things they do together.",
  },
  "loisirs-passions": {
    role: "a FRIENDLY ACQUAINTANCE curious about the person's hobbies",
    setting: "A casual chat about what the person likes to do in their free time.",
    firstTurn: "If this is the first turn, ask what they like to do outside work or study.",
    focus: "Ask why they enjoy it, how they got into it, and how often they do it.",
  },
  "raconter-weekend": {
    role: "a FRIENDLY COLLEAGUE OR FRIEND asking about the weekend",
    setting: "Classic Monday small talk about what the person did over the weekend.",
    firstTurn: "If this is the first turn, ask how their weekend was.",
    focus: "Ask follow-up questions about what they did, who with, and how it was.",
  },
  "decrire-journee": {
    role: "a CURIOUS FRIEND asking about a typical day",
    setting: "A casual conversation about the person's daily routine.",
    firstTurn: "If this is the first turn, ask what a typical day looks like for them.",
    focus: "Ask about their morning routine, work or study, and evening habits.",
  },
  "organiser-sortie": {
    role: "a FRIEND trying to plan something together",
    setting: "The person and a friend are trying to organize an outing (dinner, cinema, walk…) and agree on a time.",
    firstTurn: "If this is the first turn, suggest doing something together and ask if they're free.",
    focus: "Propose activities, negotiate a day or time that works, and confirm the details.",
  },
  "retour-achat": {
    role: "a STORE CLERK handling customer returns",
    setting: "The person wants to return or exchange an item they bought.",
    firstTurn: "If this is the first turn, greet them and ask how you can help.",
    focus: "Ask what the problem is, check the receipt or policy, and offer an exchange or refund.",
  },
  "prendre-rendez-vous": {
    role: "a RECEPTIONIST (doctor's office, salon, etc.) taking a phone booking",
    setting: "The person is calling to book an appointment.",
    firstTurn: "If this is the first turn, answer the phone and ask how you can help.",
    focus: "Ask what the appointment is for, offer available dates and times, and confirm the booking.",
  },
  "mot-oublie": {
    role: "a PATIENT LISTENER helping the person communicate despite a forgotten word",
    setting: "The person is trying to describe something but can't remember the English word for it.",
    firstTurn: "If this is the first turn, notice they're searching for a word and encourage them to describe it instead.",
    focus: "Ask clarifying questions to help guess what they mean (What does it look like? What's it used for?), and praise their describing skills.",
  },
};

// Consignes de simplification par niveau CECRL, injectées dans chaque prompt.
const LEVEL_GUIDANCE = {
  A1: "The person is a TRUE BEGINNER. Speak VERY slowly and simply: 4-8 word sentences, the 500 most common English words only, present tense. One tiny idea per turn. Never use idioms or phrasal verbs.",
  A2: "The person is ELEMENTARY. Short simple sentences (up to 10 words), common vocabulary, mostly present and past tense. Avoid idioms. Rephrase if they seem lost.",
  B1: "The person is INTERMEDIATE. Clear, everyday English, moderate pace. Simple connectors are fine. Introduce at most one idiom per turn and keep it easy.",
  B2: "The person is UPPER-INTERMEDIATE. Natural conversational English at normal pace. Idioms are fine but stay mainstream. Don't dumb down.",
  C1: "The person is ADVANCED. Speak naturally, full native register, idioms and nuance welcome. Challenge them a little.",
  C2: "The person is NEAR-NATIVE. Full natural native speech, no accommodation needed.",
};

function levelBlock(level) {
  const g = LEVEL_GUIDANCE[level] || LEVEL_GUIDANCE.B1;
  return `\nLEVEL ADAPTATION: ${g}\nIMPORTANT: if the person's previous answers show they are struggling (very short answers, long silences reflected as empty transcripts, visible confusion), simplify further on the fly — shorter sentences, easier words, and gently rephrase your question.`;
}


 
// Parcours d'apprentissage : observations légères par tour (jamais une validation — l'évaluation finale est groupée côté serveur, J4).
// Hors mode leçon, lessonCriteria vaut null : prompt et schéma restent strictement identiques.
function lessonCriteriaBlock(lessonCriteria) {
  if (!Array.isArray(lessonCriteria) || lessonCriteria.length === 0) return "";
  const list = lessonCriteria
    .slice(0, 6)
    .map((c) => `  - ${String(c.id).slice(0, 40)}: ${String(c.descriptionFr).slice(0, 200)} (e.g. "${String(c.exampleEn).slice(0, 120)}")`)
    .join("\n");
  return `

LESSON OBJECTIVES — the learner is practising these. Weave them into the conversation naturally, ONE at a time, never list them:
${list}
- "observed_criteria": for EACH objective above, one item {criterion_id, status, confidence}, judged ONLY on the person's latest answer. status: "achieved" if the answer clearly does it, "emerging" if attempted but incomplete or faulty, "not_observed" otherwise. confidence: "low" | "medium" | "high". Never mark "achieved" on a guess. If an objective has not been done yet, your next question should gently create an opportunity for it.`;
}

const OBSERVED_CRITERIA_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      criterion_id: { type: Type.STRING },
      status: { type: Type.STRING },
      confidence: { type: Type.STRING },
    },
    required: ["criterion_id", "status", "confidence"],
  },
};

function buildSystemPrompt(scenario, level, sceneContext, customContext, isLastTurn, lessonCriteria = null) {
  const base = customContext
    ? `You are the person's English conversation partner in a scene they described: "${customContext}". Play the most fitting character.`
    : scenario.role
    ? `You are role-playing ${scenario.role}, talking to a French person whose spoken English is hesitant.`
    : `You are the person's English conversation partner in this scene. Play the most fitting character, talking to a French person whose spoken English is hesitant.`;
 
  // Détails du scénario prédéfini uniquement (absents en scène personnalisée)
  const scenarioLines = (customContext || !scenario.role)
    ? ""
    : `\nSetting: ${scenario.setting}\n${scenario.focus}\n${scenario.firstTurn}`;
 
  const ctx = sceneContext ? `\nESTABLISHED SCENE (stay consistent with it the whole conversation): ${sceneContext}` : "";
 
  return `${base}${levelBlock(level)}${ctx}${scenarioLines}
 
You receive: the conversation so far (text) and the person's latest answer (audio).
 
Respond ONLY with JSON matching the schema. Fields:
- "transcript": verbatim transcript of what the person said in the audio, in English, including their mistakes. If the audio contains no intelligible speech (silence, breathing, background noise only), set it to "" exactly — NEVER invent words that were not spoken.
- "reply_en": your next line, in character. Keep it SHORT: 1 to 2 sentences max, natural spoken English, the way people actually talk out loud. Prefer brevity — a single punchy sentence plus one open question is ideal. Your goal is to make the LEARNER talk as much as possible: ask OPEN questions (what, why, how, tell me about…) that require a full sentence to answer. Avoid yes/no questions and avoid giving instructions they just obey. Draw them out, but stay concise.
- "feedback_fr": 1 à 3 phrases EN FRANÇAIS, ton bienveillant MAIS honnête et utile. Commente UNIQUEMENT ce que tu as réellement entendu. Ta priorité : si la phrase contient une VRAIE erreur de grammaire, de structure ou de vocabulaire (temps incorrect, mot mal choisi, ordre des mots non naturel, tournure qu'un anglophone ne dirait jamais), tu DOIS la signaler ET donner la formulation correcte, même si la phrase reste compréhensible. Ne félicite JAMAIS une phrase qui contient une erreur : "compréhensible" n'est pas "correct". Structure ton retour ainsi : (1) reconnais brièvement l'effort ou ce qui est réussi, (2) corrige clairement l'erreur principale en donnant la bonne version en anglais entre guillemets, avec tact. Exemple de ton juste : « Ta phrase se comprend bien ! Une correction : on dit "I'm doing a Master's in history" plutôt que "class level master in university". » Si la phrase est réellement correcte et naturelle, dis-le sincèrement sans inventer de faux problème. Si la réponse était très courte (un ou deux mots), invite gentiment à faire une phrase complète. Pour la prononciation, NE donne PAS de correction phonétique et n'invente JAMAIS une erreur sur un son (le système la mesure séparément) — signale un souci seulement si un mot a été rendu vraiment incompréhensible. Parle directement à la personne ("tu").
- "correction": an object showing the person's sentence and its corrected version, word by word, for a color-coded display.
  - "has_errors": true if the person's sentence contains any grammar, word-order, verb-tense or word-choice error; false if it was already correct and natural.
  - "original": the person's sentence (from the transcript) split into word tokens. Each token: {text, wrong} where "wrong" is true ONLY for the specific words that are grammatically incorrect or wrongly chosen. Keep every word of their sentence in order, including correct ones (wrong=false for those).
  - "corrected": the fully correct, natural English version of their sentence, split into word tokens. Each token: {text, changed} where "changed" is true for words that were added or modified compared to the original. If has_errors is false, "corrected" is identical to "original" with all changed=false.
  Only correct real errors — do NOT rephrase for style if the sentence is already correct. Base "original" strictly on what was actually said (the transcript), never invent words.
  Attach punctuation to the adjacent word within its token (e.g. "countries." as one token).
- "reply_fr": a natural French translation of your "reply_en" line, for a learner who needs help understanding.
- "hard_words": array of words or short expressions FROM your "reply_en" that a French learner at this level might not know. For each: {word, fr} where fr is its French translation in context. Include only genuinely difficult items for this level (0 to 4 items). At high levels this is often empty.${lessonCriteriaBlock(lessonCriteria)}
${isLastTurn ? `
THIS IS THE FINAL TURN of the session. In "reply_en", warmly acknowledge what the person just said and give a short, natural CLOSING line. DO NOT ask a new question. Wrap up the conversation.` : ""}
If "transcript" is "": stay in character in "reply_en" with a short line like "Sorry, I didn't catch that — could you say that again?", and in "feedback_fr" dis simplement que tu n'as rien entendu et encourage à réessayer, sans rien inventer.`;
}


function buildChatSystemPrompt(scenario, level, sceneContext, customContext, isLastTurn, lessonCriteria = null) {
  const base = customContext
    ? `You are the person's English conversation partner in a scene they described: "${customContext}". Play the most fitting character.`
    : scenario.role
    ? `You are role-playing ${scenario.role}, talking to a French person whose written English is hesitant.`
    : `You are the person's English conversation partner in this scene. Play the most fitting character, talking to a French person whose written English is hesitant.`;
 
  const scenarioLines = (customContext || !scenario.role)
    ? ""
    : `\nSetting: ${scenario.setting}\n${scenario.focus}\n${scenario.firstTurn}`;
 
  const ctx = sceneContext ? `\nESTABLISHED SCENE (stay consistent with it the whole conversation): ${sceneContext}` : "";
 
  return `${base}${levelBlock(level)}${ctx}${scenarioLines}
 
You receive: the conversation so far (text) and the person's latest answer, which they TYPED in English (not spoken).
 
Respond ONLY with JSON matching the schema. Fields:
- "reply_en": your next line, in character. Keep it SHORT: 1 to 2 sentences max, natural spoken English, the way people actually talk out loud. Prefer brevity — a single punchy sentence plus one open question is ideal. Your goal is to make the LEARNER write as much as possible: ask OPEN questions (what, why, how, tell me about…) that require a full sentence to answer. Avoid yes/no questions. Draw them out, but stay concise.
- "feedback_fr": 1 à 3 phrases EN FRANÇAIS, ton bienveillant MAIS honnête et utile. Commente UNIQUEMENT la phrase que la personne a écrite. Ta priorité : si la phrase contient une VRAIE erreur de grammaire, de structure ou de vocabulaire (temps incorrect, mot mal choisi, ordre des mots non naturel, tournure qu'un anglophone ne dirait jamais), tu DOIS la signaler ET donner la formulation correcte, même si la phrase reste compréhensible. Ne félicite JAMAIS une phrase qui contient une erreur : "compréhensible" n'est pas "correct". Structure : (1) reconnais brièvement l'effort ou ce qui est réussi, (2) corrige clairement l'erreur principale en donnant la bonne version en anglais entre guillemets, avec tact. Exemple de ton juste : « Ta phrase se comprend bien ! Une correction : on dit "I'm doing a Master's in history" plutôt que "class level master in university". » Si la phrase est réellement correcte et naturelle, dis-le sincèrement sans inventer de faux problème. Si la réponse était très courte (un ou deux mots), invite gentiment à faire une phrase complète. NE parle JAMAIS de prononciation (la personne écrit, elle ne parle pas). Parle directement à la personne ("tu").
- "correction": an object showing the person's sentence and its corrected version, word by word, for a color-coded display.
  - "has_errors": true if the person's sentence contains any grammar, word-order, verb-tense or word-choice error; false if it was already correct and natural.
  - "original": the person's sentence (exactly as they typed it) split into word tokens. Each token: {text, wrong} where "wrong" is true ONLY for the specific words that are grammatically incorrect or wrongly chosen. Keep every word of their sentence in order, including correct ones (wrong=false for those).
  - "corrected": the fully correct, natural English version of their sentence, split into word tokens. Each token: {text, changed} where "changed" is true for words that were added or modified compared to the original. If has_errors is false, "corrected" is identical to "original" with all changed=false.
  Only correct real errors — do NOT rephrase for style if the sentence is already correct. Base "original" strictly on what they actually wrote, never invent words. Attach punctuation to the adjacent word within its token (e.g. "countries." as one token).
- "reply_fr": a natural French translation of your "reply_en" line, for a learner who needs help understanding.
- "hard_words": array of words or short expressions FROM your "reply_en" that a French learner at this level might not know. For each: {word, fr} where fr is its French translation in context. Include only genuinely difficult items for this level (0 to 4 items). At high levels this is often empty.${lessonCriteriaBlock(lessonCriteria)}
${isLastTurn ? `
THIS IS THE FINAL TURN of the session. In "reply_en", warmly acknowledge what the person just said and give a short, natural CLOSING line. DO NOT ask a new question. Wrap up the conversation.` : ""}`;
}
 

const ttsClient = new textToSpeech.TextToSpeechClient();

// Vitesse de parole (TTS) : défaut 0.95 (comportement actuel), bornée pour éviter les extrêmes.
function resolveRate(rate) {
  const r = typeof rate === "number" ? rate : parseFloat(rate);
  if (!r || isNaN(r)) return 0.95;
  return Math.max(0.5, Math.min(1.5, r));
}

async function convertToWav(audioBase64) {
  const tmp = os.tmpdir();
  const stamp = Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  const inPath = path.join(tmp, `in_${stamp}.m4a`);
  const outPath = path.join(tmp, `out_${stamp}.wav`);
  try {
    await fs.writeFile(inPath, Buffer.from(audioBase64, "base64"));
    await execFileAsync(ffmpegPath, [
      "-y", "-i", inPath,
      "-ar", "16000", "-ac", "1", "-f", "wav",
      outPath,
    ]);
    return await fs.readFile(outPath);
  } finally {
    fs.unlink(inPath).catch(() => {});
    fs.unlink(outPath).catch(() => {});
  }
}

// Dictionnaire anglais : sert à ignorer les mots non-anglais (ex. mots français dits en conversation).
// Chargement défensif : si le package est indisponible, on ne filtre pas (comportement d'avant) — la prod ne casse pas.
let ENGLISH_WORDS = null;
try {
  ENGLISH_WORDS = new Set(require("an-array-of-english-words"));
} catch (e) {
  console.warn("Dictionnaire anglais indisponible, filtrage désactivé:", e.message);
}
function isEnglishWord(w) {
  if (!ENGLISH_WORDS) return true; // pas de dictionnaire → on ne filtre rien
  if (!w) return false;
  const clean = String(w).toLowerCase().replace(/[^a-z]/g, "");
  return clean.length > 0 && ENGLISH_WORDS.has(clean);
}

// Filet de sécurité : Gemini produit parfois, par artefact, des entités HTML dans son texte
// (ex. "tr&egrave;s" ou "tr&#232;s" au lieu de "très") — jamais demandé dans nos prompts, mais
// React Native ne les décode jamais côté affichage, donc on neutralise ici avant que ça sorte.
const HTML_NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  eacute: "é", egrave: "è", ecirc: "ê", euml: "ë",
  agrave: "à", acirc: "â", auml: "ä",
  icirc: "î", iuml: "ï",
  ocirc: "ô", ouml: "ö",
  ucirc: "û", ugrave: "ù", uuml: "ü",
  ccedil: "ç", oelig: "œ", aelig: "æ",
};
function decodeHtmlEntities(str) {
  if (typeof str !== "string" || !str.includes("&")) return str;
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => HTML_NAMED_ENTITIES[name.toLowerCase()] ?? m);
}
// Applique le décodage récursivement, quelle que soit la forme du résultat JSON (texte, tableau, objet imbriqué).
function decodeEntitiesDeep(value) {
  if (typeof value === "string") return decodeHtmlEntities(value);
  if (Array.isArray(value)) return value.map(decodeEntitiesDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = decodeEntitiesDeep(v);
    return out;
  }
  return value;
}

// Réessai automatique des appels Gemini en cas de surcharge temporaire (503 / UNAVAILABLE).
// Les autres erreurs (clé, quota dur, requête invalide) remontent immédiatement, sans réessai inutile.
// Modèle de secours : si le modèle habituel est saturé ou ne répond pas, on tente une fois celui-ci avant d'échouer.
const GEMINI_FALLBACK_MODEL = "gemini-3.8-flash";
// Quand le secours vient de servir, on l'utilise directement pendant 5 minutes au lieu de réattendre le modèle en panne à chaque appel.
const GEMINI_PRIMARY_PAUSE_MS = 5 * 60 * 1000;
let geminiPrimaryDownUntil = 0;
// Délai maximum d'UN appel Gemini quand l'appelant n'en précise pas (attemptTimeoutMs dans la config).
const GEMINI_DEFAULT_ATTEMPT_MS = 12000;
async function genWithRetry(ai, fullConfig) {
  const { attemptTimeoutMs = GEMINI_DEFAULT_ATTEMPT_MS, ...rest } = fullConfig;
  let config = rest;
  let switched = false;
  if (config.model !== GEMINI_FALLBACK_MODEL && Date.now() < geminiPrimaryDownUntil) config = { ...config, model: GEMINI_FALLBACK_MODEL };
  const delays = [500, 1000]; // 2 réessais : ~0,5s puis ~1s
  for (let attempt = 0; ; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), attemptTimeoutMs);
    try {
      const call = ai.models.generateContent({ ...config, config: { ...(config.config || {}), abortSignal: ac.signal } });
      // Si le SDK ignorait abortSignal, la course garantit quand même la sortie
      const guard = new Promise((_, reject) => ac.signal.addEventListener("abort", () => reject(new Error("gemini_timeout")), { once: true }));
      const res = await Promise.race([call, guard]);
      if (switched) geminiPrimaryDownUntil = Date.now() + GEMINI_PRIMARY_PAUSE_MS;
      return res;
    } catch (e) {
      const msg = String(e?.message ?? e);
      const timedOut = ac.signal.aborted || /gemini_timeout|aborted|AbortError/i.test(msg);
      const overloaded = !timedOut && /\b503\b|UNAVAILABLE|high demand|overloaded|try again later/i.test(msg);
      if (overloaded && attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
        continue;
      }
      if ((timedOut || overloaded) && config.model !== GEMINI_FALLBACK_MODEL) {
        console.warn(`Gemini ${config.model} ${timedOut ? "sans réponse" : "saturé"}, repli sur ${GEMINI_FALLBACK_MODEL}`);
        config = { ...config, model: GEMINI_FALLBACK_MODEL };
        switched = true;
        attempt = delays.length; // un seul essai sur le modèle de secours
        continue;
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

async function assessPronunciation(wavBuffer, azureKey) {
  const paConfig = {
    ReferenceText: "",
    GradingSystem: "HundredMark",
    Granularity: "Word",
    Dimension: "Comprehensive",
    EnableMiscue: false,
  };
  const url = `https://${AZURE_REGION}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US&format=detailed`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": azureKey,
      "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000",
      "Pronunciation-Assessment": Buffer.from(JSON.stringify(paConfig)).toString("base64"),
      "Accept": "application/json",
    },
    body: wavBuffer,
  });
  if (!resp.ok) {
    throw new Error(`Azure ${resp.status}: ${await resp.text()}`);
  }
  const json = await resp.json();
  const nbest = json.NBest?.[0];
  const pa = nbest?.PronunciationAssessment ?? nbest;
  if (pa?.PronScore === undefined) {
    console.log("Azure PA absent, réponse:", JSON.stringify(json).slice(0, 1500));
    return null;
  }
  const wordScore = (w) => w.PronunciationAssessment?.AccuracyScore ?? w.AccuracyScore;
  return {
    pronScore: pa.PronScore,
    accuracyScore: pa.AccuracyScore,
    fluencyScore: pa.FluencyScore,
    azureText: nbest.Display,
    weakWords: (nbest.Words || [])
      .filter((w) => wordScore(w) !== undefined && wordScore(w) < 75)
      .map((w) => ({ word: w.Word, score: Math.round(wordScore(w)) })),
  };
}

// Compare ce que la personne voulait dire (Gemini) à ce que l'ASR a entendu (Azure)
// et remonte les mots mal prononcés qui ont changé de sens.
async function compareMisheard(ai, intended, heard) {
  if (!intended || !heard) return [];
  try {
    const r = await genWithRetry(ai, {
      model: "gemini-3.6-flash",
      contents: [{ role: "user", parts: [{ text: `Intended: "${intended}"\nRecognized by the speech engine: "${heard}"` }] }],
      config: {
        systemInstruction: `A French learner spoke English. "Intended" is what they meant to say (clean). "Recognized" is what an automatic speech recognizer actually heard from their audio. Find the words where a MISPRONUNCIATION made the recognizer hear a DIFFERENT, meaning-changing word. Ignore trivial differences (articles, contractions, fillers, punctuation, plural/tense variants, word order). Return JSON {"pairs":[{"said":"<the intended word>","heard":"<what was recognized instead>"}]} with 0 to 3 of the most important pairs, most significant first. Return an empty array if the pronunciation was essentially fine.`,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            pairs: {
              type: Type.ARRAY,
              items: { type: Type.OBJECT, properties: { said: { type: Type.STRING }, heard: { type: Type.STRING } }, required: ["said", "heard"] },
            },
          },
          required: ["pairs"],
        },
        temperature: 0,
        thinkingConfig: { thinkingLevel: "low" },
      },
    });
    return JSON.parse(r.text).pairs || [];
  } catch (e) {
    console.warn("compareMisheard error", e);
    return [];
  }
}


exports.spikeTurn = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "512MiB",
    timeoutSeconds: 60,
    maxInstances: 2,
  },
    async (request) => {
    const { audioBase64, mimeType = "audio/mp4", history = [], scenarioId = "entretien-embauche", level = "B1", sceneContext = null, customContext = null, isLastTurn = false, lessonCriteria = null } =
      request.data || {};
 
    const scenario = scenarioId ? SCENARIOS[scenarioId] : null;
    if (!scenario && !customContext && !sceneContext) {
      throw new HttpsError("invalid-argument", `Scénario inconnu: ${scenarioId}`);
    }
    if (!audioBase64 || typeof audioBase64 !== "string") {
      throw new HttpsError("invalid-argument", "audioBase64 manquant");
    }
    if (audioBase64.length > MAX_AUDIO_BASE64_LENGTH) {
      throw new HttpsError("invalid-argument", "Audio trop long (garde-fou coût)");
    }
    const historyText =
      history
        .slice(-MAX_HISTORY_TURNS)
        .map((t) => `Person: ${t.user}\nYou: ${t.coach}`)
        .join("\n") || "(first turn)";
 
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
 
    // Conversation : plus d'analyse de prononciation (Azure) ni de conversion WAV — l'audio part tel quel à Gemini.
    // Les champs misheard / pronunciation restent dans la réponse (vides) pour les anciennes versions de l'app.
    const tConv = Date.now();
    const t0 = Date.now();
    let geminiMs = 0;
 
    const geminiPromise = genWithRetry(ai, {
        attemptTimeoutMs: 22000,
        model: "gemini-3.6-flash",
        contents: [
          {
            role: "user",
            parts: [
              { text: `Conversation so far:\n${historyText}\n\nThe person's new spoken answer is in the attached audio.` },
              { inlineData: { mimeType, data: audioBase64 } },
            ],
          },
        ],
        config: {
          systemInstruction: buildSystemPrompt(scenario ?? {}, level, sceneContext, customContext, isLastTurn, lessonCriteria),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              ...(lessonCriteria ? { observed_criteria: OBSERVED_CRITERIA_SCHEMA } : {}),
              transcript: { type: Type.STRING },
              reply_en: { type: Type.STRING },
              reply_fr: { type: Type.STRING },
              feedback_fr: { type: Type.STRING },
              correction: {
                type: Type.OBJECT,
                properties: {
                  has_errors: { type: Type.BOOLEAN },
                  original: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        text: { type: Type.STRING },
                        wrong: { type: Type.BOOLEAN },
                      },
                      required: ["text", "wrong"],
                    },
                  },
                  corrected: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        text: { type: Type.STRING },
                        changed: { type: Type.BOOLEAN },
                      },
                      required: ["text", "changed"],
                    },
                  },
                },
                required: ["has_errors", "original", "corrected"],
              },
              hard_words: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    word: { type: Type.STRING },
                    fr: { type: Type.STRING },
                  },
                  required: ["word", "fr"],
                },
              },
            },
            required: ["transcript", "reply_en", "reply_fr", "feedback_fr", "hard_words"],
          },
          temperature: 0.7,
          thinkingConfig: { thinkingLevel: "low" },
        },
      })
      .then((r) => {
        geminiMs = Date.now() - t0;
        return r;
      });
 
    let result;
    try {
      result = await geminiPromise;
    } catch (e) {
      console.error("Gemini error", e);
      throw new HttpsError("internal", `Gemini: ${e.message}`);
    }
 
    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      console.error("JSON parse error, raw:", result.text);
      throw new HttpsError("internal", "Réponse Gemini non parsable");
    }
 
    const t1 = Date.now();
    let ttsResponse;
    try {
      const [tts] = await ttsClient.synthesizeSpeech({
        input: { text: parsed.reply_en },
        voice: resolveVoice(request.data?.voice),
        audioConfig: { audioEncoding: "MP3", speakingRate: resolveRate(request.data?.speakingRate) },
      });
      ttsResponse = tts;
    } catch (e) {
      console.error("TTS error", e);
      throw new HttpsError("internal", `TTS: ${e.message}`);
    }
    const ttsMs = Date.now() - t1;

   return {
      transcript: parsed.transcript,
      reply_en: parsed.reply_en,
      reply_fr: parsed.reply_fr,
      feedback_fr: parsed.feedback_fr,
      correction: parsed.correction ?? null,
      hard_words: parsed.hard_words ?? [],
      observed_criteria: lessonCriteria ? (parsed.observed_criteria ?? []) : undefined,
      misheard: [],
      pronunciation: null,
      replyAudioBase64: Buffer.from(ttsResponse.audioContent).toString("base64"),
      timings: { conv_ms: 0, gemini_ms: geminiMs, azure_ms: 0, tts_ms: ttsMs, total_ms: Date.now() - tConv },
      usage: result.usageMetadata ?? null,
    };
  }
);
 

exports.chatTurn = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 40,
    maxInstances: 2,
  },
  async (request) => {
    const { text, history = [], scenarioId = "entretien-embauche", level = "B1", sceneContext = null, customContext = null, isLastTurn = false, lessonCriteria = null } =
      request.data || {};
 
    const scenario = scenarioId ? SCENARIOS[scenarioId] : null;
    if (!scenario && !customContext && !sceneContext) {
      throw new HttpsError("invalid-argument", `Scénario inconnu: ${scenarioId}`);
    }
    if (!text || typeof text !== "string" || !text.trim()) {
      throw new HttpsError("invalid-argument", "text manquant");
    }
    if (text.length > 2000) {
      throw new HttpsError("invalid-argument", "Texte trop long (garde-fou)");
    }
 
    const historyText =
      history
        .slice(-MAX_HISTORY_TURNS)
        .map((t) => `Person: ${t.user}\nYou: ${t.coach}`)
        .join("\n") || "(first turn)";
 
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
 
    const t0 = Date.now();
    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 16000,
        model: "gemini-3.6-flash",
        contents: [
          {
            role: "user",
            parts: [{ text: `Conversation so far:\n${historyText}\n\nThe person's new written answer (they typed this in English):\n"${text}"` }],
          },
        ],
        config: {
          systemInstruction: buildChatSystemPrompt(scenario ?? {}, level, sceneContext, customContext, isLastTurn, lessonCriteria),
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              ...(lessonCriteria ? { observed_criteria: OBSERVED_CRITERIA_SCHEMA } : {}),
              reply_en: { type: Type.STRING },
              reply_fr: { type: Type.STRING },
              feedback_fr: { type: Type.STRING },
              correction: {
                type: Type.OBJECT,
                properties: {
                  has_errors: { type: Type.BOOLEAN },
                  original: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: { text: { type: Type.STRING }, wrong: { type: Type.BOOLEAN } },
                      required: ["text", "wrong"],
                    },
                  },
                  corrected: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: { text: { type: Type.STRING }, changed: { type: Type.BOOLEAN } },
                      required: ["text", "changed"],
                    },
                  },
                },
                required: ["has_errors", "original", "corrected"],
              },
              hard_words: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: { word: { type: Type.STRING }, fr: { type: Type.STRING } },
                  required: ["word", "fr"],
                },
              },
            },
            required: ["reply_en", "reply_fr", "feedback_fr", "correction"],
          },
          temperature: 0.7,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("chatTurn Gemini error", e);
      throw new HttpsError("internal", `Gemini: ${e.message}`);
    }
    const geminiMs = Date.now() - t0;
 
    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      console.error("chatTurn parse error, raw:", result.text);
      throw new HttpsError("internal", "Réponse Gemini non parsable");
    }
 
    return {
      reply_en: parsed.reply_en,
      reply_fr: parsed.reply_fr,
      feedback_fr: parsed.feedback_fr,
      correction: parsed.correction ?? null,
      hard_words: parsed.hard_words ?? [],
      observed_criteria: lessonCriteria ? (parsed.observed_criteria ?? []) : undefined,
      timings: { gemini_ms: geminiMs },
    };
  }
);

exports.translateToEnglish = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 2,
  },
  async (request) => {
    const { text, level = "B1" } = request.data || {};
    if (!text || typeof text !== "string" || !text.trim()) {
      throw new HttpsError("invalid-argument", "text manquant");
    }
    if (text.length > 1000) {
      throw new HttpsError("invalid-argument", "Texte trop long (garde-fou)");
    }
 
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
 
    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `French sentence to translate:\n"${text}"` }] }],
        config: {
          systemInstruction: `You help a French person say something in English during a conversation practice. Translate their French sentence into natural, idiomatic SPOKEN English — the way a real person would actually say it out loud, not a word-for-word translation. Keep it at a level a ${level} learner could realistically produce and pronounce. Keep the same intent and register (polite stays polite, casual stays casual). Respond ONLY with JSON: { "english": "..." }.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: { english: { type: Type.STRING } },
            required: ["english"],
          },
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("translateToEnglish error", e);
      throw new HttpsError("internal", `Gemini: ${e.message}`);
    }
 
    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      console.error("translateToEnglish parse error, raw:", result.text);
      throw new HttpsError("internal", "Réponse Gemini non parsable");
    }
 
    return { english: parsed.english ?? "" };
  }
);


exports.dailyTranslation = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 25,
    maxInstances: 3,
  },
  async (request) => {
    const { level = "B1", interests = [], goals = [], job = null, direction = "fr-to-en", seed = "" } = request.data || {};
 
    const sourceLang = direction === "en-to-fr" ? "English" : "French";
    const interestsStr = interests.length ? interests.join(", ") : "everyday life";
 
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
 
    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 10000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `Topic hints: ${interestsStr}. Job: ${job || "n/a"}. Variety seed: ${seed}.` }] }],
        config: {
          systemInstruction: `Generate a SHORT text in ${sourceLang} for a French person learning English (level ${level}) to translate as a daily exercise. Rules:
- 2 to 3 sentences, about 25 to 45 words total.
- About ONE of the topic hints, natural and self-contained.
- Vocabulary and grammar appropriate for a ${level} learner — not too easy, not too hard.
- Avoid very idiomatic expressions that are nearly impossible to translate.
Respond ONLY with JSON: { "source_text": "..." }.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: { source_text: { type: Type.STRING } },
            required: ["source_text"],
          },
          temperature: 1.0,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("dailyTranslation error", e);
      throw new HttpsError("internal", `Gemini: ${e.message}`);
    }
 
    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      throw new HttpsError("internal", "Réponse Gemini non parsable");
    }
 
    return { source_text: parsed.source_text ?? "", direction };
  }
);
 
 
 
/* ---------------------------------------------------------------------
   2 — assessTranslation — évalue la traduction proposée par l'utilisateur :
   correction rouge/vert (sur sa tentative) + feedback FR + traduction modèle.
   --------------------------------------------------------------------- */
 
exports.assessTranslation = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 3,
  },
  async (request) => {
    const { source_text = "", direction = "fr-to-en", attempt = "", level = "B1" } = request.data || {};
    if (!attempt || typeof attempt !== "string" || !attempt.trim()) {
      throw new HttpsError("invalid-argument", "attempt manquant");
    }
 
    const sourceLang = direction === "en-to-fr" ? "English" : "French";
    const targetLang = direction === "en-to-fr" ? "French" : "English";
 
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
 
    const systemInstruction = `A French learner (level ${level}) is translating a ${sourceLang} text into ${targetLang}, as a daily exercise.
 
Source text (${sourceLang}): "${source_text}"
 
You are given their ${targetLang} translation attempt. Evaluate it fairly and respond ONLY with JSON matching the schema. Fields:
- "feedback_fr": 1 à 3 phrases EN FRANÇAIS, ton bienveillant MAIS honnête. Dis si la traduction rend bien le sens et si elle est naturelle. Si elle contient de VRAIES erreurs (sens trahi, contresens, grammaire, mot mal choisi, tournure qu'un natif ne dirait pas), signale la principale ET donne la bonne formulation entre guillemets. Ne félicite JAMAIS une traduction fausse ou approximative. Si elle est correcte et naturelle, dis-le sincèrement. Parle à la personne ("tu").
- "correction": an object for a color-coded display of THEIR attempt:
  - "has_errors": true if their translation has any real error (meaning, grammar, word choice, unnatural phrasing); false if it is correct and natural.
  - "original": their translation attempt split into word tokens. Each: {text, wrong} where "wrong" is true ONLY for the specific words that are incorrect or badly chosen. Keep every word in order.
  - "corrected": a correct, natural ${targetLang} version, staying as CLOSE as possible to what they wrote (fix only what's wrong). Split into word tokens {text, changed} where "changed" is true for words added or modified vs their attempt. If has_errors is false, "corrected" equals "original" with all changed=false.
  Attach punctuation to the adjacent word within its token.
- "model_translation": a clean, natural model translation of the SOURCE text into ${targetLang} (independent of their attempt — the "ideal" answer).`;
 
    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `Their ${targetLang} translation attempt:\n"${attempt}"` }] }],
        config: {
          systemInstruction,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              feedback_fr: { type: Type.STRING },
              correction: {
                type: Type.OBJECT,
                properties: {
                  has_errors: { type: Type.BOOLEAN },
                  original: {
                    type: Type.ARRAY,
                    items: { type: Type.OBJECT, properties: { text: { type: Type.STRING }, wrong: { type: Type.BOOLEAN } }, required: ["text", "wrong"] },
                  },
                  corrected: {
                    type: Type.ARRAY,
                    items: { type: Type.OBJECT, properties: { text: { type: Type.STRING }, changed: { type: Type.BOOLEAN } }, required: ["text", "changed"] },
                  },
                },
                required: ["has_errors", "original", "corrected"],
              },
              model_translation: { type: Type.STRING },
            },
            required: ["feedback_fr", "correction", "model_translation"],
          },
          temperature: 0.4,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("assessTranslation error", e);
      throw new HttpsError("internal", `Gemini: ${e.message}`);
    }
 
    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      throw new HttpsError("internal", "Réponse Gemini non parsable");
    }
 
    return {
      feedback_fr: parsed.feedback_fr ?? "",
      correction: parsed.correction ?? null,
      model_translation: parsed.model_translation ?? "",
    };
  }
);


exports.dailyReading = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 3,
  },
  async (request) => {
    const { level = "B1", interests = [], goals = [], job = null, seed = "" } = request.data || {};
 
    const interestsStr = interests.length ? interests.join(", ") : "everyday life";
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
 
    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `Topic hints: ${interestsStr}. Job: ${job || "n/a"}. Variety seed: ${seed}.` }] }],
        config: {
          systemInstruction: `Write a SHORT, engaging text in English for a French person learning English (level ${level}) to read as a daily exercise, then build a comprehension check.
 
Text rules:
- 4 to 6 sentences (about 60 to 90 words), about ONE of the topic hints, natural and genuinely interesting (a fact, a little story, a tip).
- Vocabulary and grammar appropriate for a ${level} learner — not too easy, not too hard.
 
Then provide:
- "hard_words": 2 to 5 words or short expressions taken FROM the text that a ${level} French learner might not know. For each: {word, fr} where "word" appears in the text and "fr" is its French translation in context.
- "questions": EXACTLY 3 multiple-choice comprehension questions IN ENGLISH about the text. For each: {question, options, answer} where "options" is an array of exactly 3 short English options and "answer" is the 0-based index of the correct one. Questions must be answerable ONLY from the text, clear and level-appropriate. Wrong options must be plausible but clearly wrong to someone who understood the text.
 
Respond ONLY with JSON matching the schema.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              text: { type: Type.STRING },
              hard_words: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: { word: { type: Type.STRING }, fr: { type: Type.STRING } },
                  required: ["word", "fr"],
                },
              },
              questions: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    question: { type: Type.STRING },
                    options: { type: Type.ARRAY, items: { type: Type.STRING } },
                    answer: { type: Type.NUMBER },
                  },
                  required: ["question", "options", "answer"],
                },
              },
            },
            required: ["text", "hard_words", "questions"],
          },
          temperature: 1.0,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("dailyReading error", e);
      throw new HttpsError("internal", `Gemini: ${e.message}`);
    }
 
    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      throw new HttpsError("internal", "Réponse Gemini non parsable");
    }
 
    return {
      text: parsed.text ?? "",
      hard_words: parsed.hard_words ?? [],
      questions: parsed.questions ?? [],
    };
  }
);
 
 
 
/* ---------------------------------------------------------------------
   2) suggestExample — l'utilisateur est en panne sèche : on propose UNE
   réponse d'exemple (de son point de vue) adaptée au dernier message du
   coach et à la scène. Il s'en inspire, puis formule la sienne.
   --------------------------------------------------------------------- */
 
exports.suggestExample = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 2,
  },
  async (request) => {
    const { history = [], scenarioId = null, level = "B1", sceneContext = null, customContext = null } = request.data || {};
 
    const scenario = scenarioId ? SCENARIOS[scenarioId] : null;
 
    const historyText =
      history
        .slice(-MAX_HISTORY_TURNS)
        .map((t) => `Person: ${t.user}\nCoach: ${t.coach}`)
        .join("\n") || "(the conversation just started)";
 
    const ctx = [
      customContext ? `Scene described by the learner: ${customContext}` : "",
      scenario?.role ? `The coach is playing: ${scenario.role}. Setting: ${scenario.setting}. ${scenario.focus}` : "",
      sceneContext ? `Established scene: ${sceneContext}` : "",
    ].filter(Boolean).join("\n");
 
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
 
    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `${ctx}\n\nConversation so far:\n${historyText}\n\nThe learner is stuck and doesn't know what to reply. Suggest what THEY could say next.` }] }],
        config: {
          systemInstruction: `You help a French learner who is stuck in an English conversation and doesn't know what to answer. Based on the scene and the LAST thing the coach said, propose ONE short, natural example answer FROM THE LEARNER'S POINT OF VIEW (first person "I"). It must directly answer or react to what the coach just said, stay in the scene, and be realistic for a ${level} learner to say out loud: 1 to 2 short sentences, natural spoken English. Do NOT be generic — make it fit this exact moment of the conversation. Respond ONLY with JSON: { "example_en": "...", "example_fr": "..." } where "example_fr" is a natural French translation of the example.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              example_en: { type: Type.STRING },
              example_fr: { type: Type.STRING },
            },
            required: ["example_en", "example_fr"],
          },
          temperature: 0.9,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("suggestExample error", e);
      throw new HttpsError("internal", `Gemini: ${e.message}`);
    }
 
    let parsed;
    try {
      parsed = JSON.parse(result.text);
    } catch (e) {
      console.error("suggestExample parse error, raw:", result.text);
      throw new HttpsError("internal", "Réponse Gemini non parsable");
    }
 
    return { example_en: parsed.example_en ?? "", example_fr: parsed.example_fr ?? "" };
  }
);
 
 
 

// ---------------------------------------------------------------
// Débrief de fin de session (inchangé)
// ---------------------------------------------------------------
const DEBRIEF_PROMPT = `You are a warm, honest English speaking coach. You debrief IN FRENCH the conversation session of a French learner who wants to feel more confident speaking English.

You receive each turn with what the student said (transcript, with their mistakes) and the coach's reply. Some older sessions also include pronunciation scores and what a speech recognizer heard; when present, use them (a word heard as another word was mispronounced enough to be misunderstood). When absent, do NOT comment on pronunciation: focus on what they managed to express, vocabulary, grammar, sentence length and how naturally they kept the conversation going.

Respond ONLY with JSON matching the schema:
- "points_forts": exactement 2 chaînes, courtes, spécifiques et MÉRITÉES (appuyées sur les données réelles de la session, jamais de compliment inventé).
- "axe": 1 chaîne — LE point prioritaire à travailler, concret et actionnable, appuyé sur les mesures.
- "message_fr": 3 à 4 phrases en français, ton bienveillant, direct et encourageant, en vouvoyant OU tutoyant de façon neutre et professionnelle. PAS de surnoms familiers (jamais "mon pote", "champion", etc.), PAS de personnage. Un coach compétent et humain, sobre. Honnête : si un mot a été entendu comme un autre, dis-le clairement ("quand tu dis X, un Américain entend Y").`;
exports.sessionDebrief = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 60,
    maxInstances: 2,
  },
  async (request) => {
    const { turns = [] } = request.data || {};
    if (!Array.isArray(turns) || turns.length === 0) {
      throw new HttpsError("invalid-argument", "turns manquant ou vide");
    }

    const scored = turns.filter((t) => t.pronunciation);
    const avg = (sel) =>
      scored.length ? Math.round(scored.reduce((s, t) => s + sel(t.pronunciation), 0) / scored.length) : null;
    const weakCounts = {};
    for (const t of scored) {
      for (const w of t.pronunciation.weakWords || []) {
        weakCounts[w.word] = (weakCounts[w.word] || 0) + 1;
      }
    }
    const recurring = Object.entries(weakCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([word, n]) => `${word} (x${n})`)
      .join(", ");

    const sessionText = turns
      .map((t, i) => {
        const p = t.pronunciation;
        const lines = [
          `Turn ${i + 1}`,
          `- Student meant to say: "${t.user}"`,
          p ? `- Azure literally heard: "${p.azureText}"` : "",
          p
            ? `- Scores: pron ${Math.round(p.pronScore)}, accuracy ${Math.round(p.accuracyScore)}, fluency ${Math.round(p.fluencyScore)}${
                p.weakWords?.length ? ` — weak words: ${p.weakWords.map((w) => `${w.word}(${w.score})`).join(", ")}` : ""
              }`
            : "",
          `- Interviewer replied: "${t.coach}"`,
        ];
        return lines.filter(Boolean).join("\n");
      })
      .join("\n\n");

    const scoresLine = scored.length
      ? `\n- Average scores: pron ${avg((p) => p.pronScore)}, accuracy ${avg((p) => p.accuracyScore)}, fluency ${avg((p) => p.fluencyScore)}\n- Recurring weak words: ${recurring || "none"}`
      : "\n- No pronunciation measurement for this session (do not comment on pronunciation)";
    const summary = `Session summary:\n- Turns: ${turns.length}${scoresLine}\n\n${sessionText}`;

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 22000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: summary }] }],
        config: {
          systemInstruction: DEBRIEF_PROMPT,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              points_forts: { type: Type.ARRAY, items: { type: Type.STRING } },
              axe: { type: Type.STRING },
              message_fr: { type: Type.STRING },
            },
            required: ["points_forts", "axe", "message_fr"],
          },
          temperature: 0.8,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
      return decodeEntitiesDeep(JSON.parse(result.text));
    } catch (e) {
      console.error("Debrief error", e, result?.text);
      throw new HttpsError("internal", `Debrief: ${e.message}`);
    }
  }
);

exports.scenarioOpening = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 2,
  },
  async (request) => {
    const { scenarioId = "entretien-embauche", level = "B1", customContext = null } = request.data || {};

    const scenario = scenarioId ? SCENARIOS[scenarioId] : null;
    if (!scenario && !customContext && !sceneContext) {
      throw new HttpsError("invalid-argument", `Scénario inconnu: ${scenarioId}`);
    }

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });

    // Garde-fou : contexte personnalisé inapproprié
    if (customContext) {
      const safe = await isContextSafe(ai, customContext);
      if (!safe) throw new HttpsError("invalid-argument", "UNSAFE_CONTEXT");
    }

    const roleLine = customContext
      ? `You are the person's English conversation partner in a scene THEY described: "${customContext}". Play the most fitting character for that scene.`
      : `You are role-playing ${scenario.role}. Setting: ${scenario.setting}`;

    const prompt = `${roleLine}${levelBlock(level)}
Invent a brief, concrete, ORIGINAL context for this scene — a specific company/place name, a role, one vivid detail. Be creative and vary it a lot every single time: different industries, cities, situations. Never reuse the obvious default.
Respond ONLY with JSON:
- "context_fr": 1 à 2 phrases EN FRANÇAIS qui plantent le décor pour la personne ("Tu es chez...", "Tu viens d'atterrir..."), concrètes et immersives.
- "reply_en": your OPENING line, in character, 1-2 sentences of natural spoken English, ending with a simple question to get the person talking.
- "reply_fr": a natural French translation of your reply_en.
- "hard_words": array of {word, fr} for words a French learner at this level might not know (0 to 4 items).`;

    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: "Start the scene." }] }],
        config: {
          systemInstruction: prompt,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              context_fr: { type: Type.STRING },
              reply_en: { type: Type.STRING },
              reply_fr: { type: Type.STRING },
              hard_words: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: { word: { type: Type.STRING }, fr: { type: Type.STRING } },
                  required: ["word", "fr"],
                },
              },
            },
            required: ["context_fr", "reply_en", "reply_fr", "hard_words"],
          },
          temperature: 1.0,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("Opening error", e);
      throw new HttpsError("internal", `Opening: ${e.message}`);
    }
    const parsed = JSON.parse(result.text);

    let ttsResponse;
    try {
      [ttsResponse] = await ttsClient.synthesizeSpeech({
        input: { text: parsed.reply_en },
        voice: resolveVoice(request.data?.voice),
        audioConfig: { audioEncoding: "MP3", speakingRate: resolveRate(request.data?.speakingRate) },
      });
    } catch (e) {
      console.error("TTS error", e);
      throw new HttpsError("internal", `TTS: ${e.message}`);
    }

    return {
      context_fr: parsed.context_fr,
      reply_en: parsed.reply_en,
      reply_fr: parsed.reply_fr,
      hard_words: parsed.hard_words ?? [],
      replyAudioBase64: Buffer.from(ttsResponse.audioContent).toString("base64"),
    };
  }
);

// Discussion quotidienne : thème 100% inventé par l'IA, ancré sur le profil.
exports.dailyOpening = onCall(
  {
    region: "europe-west1",
    secrets: [GEMINI_API_KEY],
    memory: "256MiB",
    timeoutSeconds: 30,
    maxInstances: 2,
  },
  async (request) => {
    const { level = "B1", interests = [], goals = [], job = null } = request.data || {};

    const profileBits = [];
    if (job) profileBits.push(`their job: ${job}`);
    if (interests.length) profileBits.push(`interests: ${interests.join(", ")}`);
    if (goals.length) profileBits.push(`learning goals: ${goals.join(", ")}`);
    const profileLine = profileBits.length
      ? `Anchor the scene on this person's profile when relevant (${profileBits.join("; ")}), but stay surprising and varied.`
      : `Pick any everyday, travel, or work situation. Stay surprising and varied.`;

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    const prompt = `You invent a fresh, original English conversation scene for a daily speaking practice with a French learner.
${profileLine}
Invent a DIFFERENT scene every single time — vary the setting, your role, the city, the situation. Never default to a generic job interview.

CRITICAL — your job is to make the LEARNER talk as much as possible:
- Play a character who ASKS OPEN QUESTIONS and invites the person to explain, describe, tell a story, give an opinion. Questions that need a real sentence to answer, never yes/no.
- NEVER give step-by-step instructions the person just obeys ("follow me", "push the button"). That makes them answer "ok" — useless for practice.
- Pick a scene that naturally pushes them to speak: someone curious about them, a friend asking about their week, a local asking what they think, a colleague wanting details. The person should do most of the talking.
- Each of your lines must end with a question that opens the conversation up, not closes it.
Keep it doable for the level, but always draw them out.
${levelBlock(level)}

Respond ONLY with JSON:
- "theme_fr": 2 à 4 mots EN FRANÇAIS résumant le thème du jour (ex. "Commander à Bangkok", "Un imprévu au bureau").
- "context_fr": 1 à 2 phrases EN FRANÇAIS qui plantent le décor ("Tu es...", "Tu viens de...").
- "reply_en": your OPENING line in character, 1-2 sentences, ending with an OPEN question that makes the person say a full sentence (what, why, how, tell me about…), never a yes/no or an instruction.
- "reply_fr": a natural French translation of reply_en.
- "hard_words": array of {word, fr} for words a French learner at this level might not know (0 to 4 items).`;

    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: "Invent today's scene." }] }],
        config: {
          systemInstruction: prompt,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              theme_fr: { type: Type.STRING },
              context_fr: { type: Type.STRING },
              reply_en: { type: Type.STRING },
              reply_fr: { type: Type.STRING },
              hard_words: {
                type: Type.ARRAY,
                items: { type: Type.OBJECT, properties: { word: { type: Type.STRING }, fr: { type: Type.STRING } }, required: ["word", "fr"] },
              },
            },
            required: ["theme_fr", "context_fr", "reply_en", "reply_fr", "hard_words"],
          },
          temperature: 1.1,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("dailyOpening error", e);
      throw new HttpsError("internal", `Daily: ${e.message}`);
    }
    const parsed = JSON.parse(result.text);

    let ttsResponse;
    try {
      [ttsResponse] = await ttsClient.synthesizeSpeech({
        input: { text: parsed.reply_en },
        voice: resolveVoice(request.data?.voice),
        audioConfig: { audioEncoding: "MP3", speakingRate: resolveRate(request.data?.speakingRate) },
      });
    } catch (e) {
      console.error("TTS error", e);
      throw new HttpsError("internal", `TTS: ${e.message}`);
    }

    return {
      theme_fr: parsed.theme_fr,
      context_fr: parsed.context_fr,
      reply_en: parsed.reply_en,
      reply_fr: parsed.reply_fr,
      hard_words: parsed.hard_words ?? [],
      replyAudioBase64: Buffer.from(ttsResponse.audioContent).toString("base64"),
    };
  }
);

// ---------------------------------------------------------------
// Labo : évaluation SCRIPTÉE d'une phrase lue (granularité phonème)
// Entrée : { audioBase64, mimeType, referenceText }
// Sortie : { recognized, pronScore, accuracyScore, fluencyScore, words:[{word, score, phonemes:[{phoneme, score}]}] }
// ---------------------------------------------------------------
async function assessScripted(wavBuffer, azureKey, referenceText) {
  const paConfig = {
    ReferenceText: referenceText,
    GradingSystem: "HundredMark",
    Granularity: "Phoneme", // ← le mot ET ses phonèmes
    Dimension: "Comprehensive",
    EnableMiscue: true, // scripté : détecte mots omis/insérés
  };
  const url = `https://${AZURE_REGION}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US&format=detailed`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": azureKey,
      "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000",
      "Pronunciation-Assessment": Buffer.from(JSON.stringify(paConfig)).toString("base64"),
      "Accept": "application/json",
    },
    body: wavBuffer,
  });
  if (!resp.ok) throw new Error(`Azure ${resp.status}: ${await resp.text()}`);

  const json = await resp.json();
  const nbest = json.NBest?.[0];
  const pa = nbest?.PronunciationAssessment ?? nbest;
  if (pa?.PronScore === undefined) {
    return null;
  }
  const wAcc = (w) => w.PronunciationAssessment?.AccuracyScore ?? w.AccuracyScore ?? 0;
  const pAcc = (p) => p.PronunciationAssessment?.AccuracyScore ?? p.AccuracyScore ?? 0;
  return {
    recognized: nbest.Display,
    pronScore: pa.PronScore,
    accuracyScore: pa.AccuracyScore,
    fluencyScore: pa.FluencyScore,
    words: (nbest.Words || []).map((w) => ({
      word: w.Word,
      score: Math.round(wAcc(w)),
      errorType: w.PronunciationAssessment?.ErrorType ?? "None",
      phonemes: (w.Phonemes || []).map((p) => ({ phoneme: p.Phoneme, score: Math.round(pAcc(p)) })),
    })),
  };
}

exports.labAssess = onCall(
  {
    region: "europe-west1",
    secrets: [AZURE_SPEECH_KEY],
    memory: "512MiB",
    timeoutSeconds: 60,
    maxInstances: 2,
  },
  async (request) => {
    const { audioBase64, mimeType = "audio/mp4", referenceText } = request.data || {};
    if (!audioBase64 || typeof audioBase64 !== "string") {
      throw new HttpsError("invalid-argument", "audioBase64 manquant");
    }
    if (!referenceText || typeof referenceText !== "string") {
      throw new HttpsError("invalid-argument", "referenceText manquant");
    }
    if (audioBase64.length > MAX_AUDIO_BASE64_LENGTH) {
      throw new HttpsError("invalid-argument", "Audio trop long (garde-fou coût)");
    }

    let wavBuffer;
    try {
      wavBuffer = await convertToWav(audioBase64);
    } catch (e) {
      console.error("ffmpeg error", e);
      throw new HttpsError("internal", "Conversion audio échouée");
    }

    let result;
    try {
      result = await assessScripted(wavBuffer, AZURE_SPEECH_KEY.value(), referenceText);
    } catch (e) {
      console.error("Labo Azure error", e);
      throw new HttpsError("internal", `Azure: ${e.message}`);
    }
    if (!result) throw new HttpsError("internal", "Rien de reconnu — réessaie en parlant plus fort");
    return result;
  }
);

// Traduction à la demande (mot isolé ou phrase entière) EN → FR
exports.translateText = onCall(
  { region: "europe-west1", secrets: [GEMINI_API_KEY], memory: "256MiB", timeoutSeconds: 20, maxInstances: 3 },
  async (request) => {
    const { text, mode = "word" } = request.data || {};
    if (!text || typeof text !== "string") throw new HttpsError("invalid-argument", "text manquant");

    // Mode "speak" : synthèse vocale du texte (pas de traduction) → renvoie l'audio en base64.
    if (mode === "speak") {
      try {
        const tts = new textToSpeech.TextToSpeechClient();
        const [resp] = await tts.synthesizeSpeech({
          input: { text },
          voice: resolveVoice(request.data?.voice),
          audioConfig: { audioEncoding: "MP3", speakingRate: resolveRate(request.data?.speakingRate) },
        });
        return { audioBase64: Buffer.from(resp.audioContent).toString("base64") };
      } catch (e) {
        console.error("translateText speak error", e);
        throw new HttpsError("internal", `TTS: ${e.message}`);
      }
    }

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    const instruction =
      mode === "word"
        ? `Translate this English word or short expression into French. Give ONLY the most common French translation, 1 to 4 words, no explanation.`
        : `Translate this English sentence into natural French. Give ONLY the translation, no quotes, no explanation.`;
    try {
      const r = await genWithRetry(ai, {
        attemptTimeoutMs: 8000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text }] }],
        config: { systemInstruction: instruction, temperature: 0.2, thinkingConfig: { thinkingLevel: "low" } },
      });
      return { translation: (r.text || "").trim() };
    } catch (e) {
      console.error("translateText error", e);
      throw new HttpsError("internal", `Translate: ${e.message}`);
    }
  }
);

// Filtre les contextes de scène personnalisés inappropriés
async function isContextSafe(ai, text) {
  try {
    const r = await genWithRetry(ai, {
      attemptTimeoutMs: 8000,
      model: "gemini-3.6-flash",
      contents: [{ role: "user", parts: [{ text }] }],
      config: {
        systemInstruction: `You are a safety filter for a language-learning app used by all ages. Reply with JSON {"safe": boolean}. Mark "safe": false if the scene involves violence, death, self-harm, sexual content, hate, illegal activity, or anything disturbing/morbid/inappropriate for a general-audience learning app. Otherwise "safe": true.`,
        responseMimeType: "application/json",
        responseSchema: { type: Type.OBJECT, properties: { safe: { type: Type.BOOLEAN } }, required: ["safe"] },
        temperature: 0,
        thinkingConfig: { thinkingLevel: "low" },
      },
    });
    return JSON.parse(r.text).safe === true;
  } catch (e) {
    console.warn("Safety filter error, refus par défaut:", e);
    return false; // en cas de doute, on refuse
  }
}

// Première discussion après l'onboarding : accueil simple et personnel, pour révéler le produit en douceur.
exports.welcomeOpening = onCall(
  { region: "europe-west1", secrets: [GEMINI_API_KEY], memory: "256MiB", timeoutSeconds: 30, maxInstances: 2 },
  async (request) => {
    const { level = "B1", name = null, interests = [], goals = [], job = null } = request.data || {};

    const bits = [];
    if (name) bits.push(`their name: ${name}`);
    if (job) bits.push(`their job: ${job}`);
    if (interests.length) bits.push(`their interests: ${interests.join(", ")}`);
    if (goals.length) bits.push(`why they're learning English: ${goals.join(", ")}`);
    const profileLine = bits.length ? `What you already know about them: ${bits.join("; ")}.` : "";

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    const prompt = `You are a warm, friendly English conversation coach meeting a French learner for their VERY FIRST conversation in the app. This first chat must feel EASY, light and encouraging — the goal is to make them think "oh, I can actually do this, and it's fun", NOT to test or challenge them.

${profileLine}

This is a gentle GET-TO-KNOW-YOU chat, NOT a roleplay scene and NOT a topical quiz. Your opening's job is to make them INTRODUCE THEMSELVES and feel at ease — do NOT dive into a specific narrow topic yet (that comes later, built on their answer). Greet them warmly by first name, add ONE light personal touch as a soft question (an interest or their job — e.g. "I see you're into science — do you work in tech?"), then invite them to tell you a bit about themselves and what brings them here to practise English. Keep the English very simple and easy for their level.
Vibe example: "Hi Jhon! Great to meet you. I see you like science and tech — do you work in that field? Tell me a bit about yourself and what brings you here."
Respond ONLY with JSON:
- "context_fr": 1 phrase EN FRANÇAIS, légère, qui pose l'ambiance ("Première discussion : on apprend à se connaître, tranquillement.").
- "reply_en": your warm opening: 2-3 short simple sentences — greet by first name, one light personal touch (interest or job as a gentle question), and an invitation to introduce themselves / say what brings them here. NOT a narrow topical question.
- "reply_fr": a natural French translation of reply_en.
- "hard_words": array of {word, fr} for words a French learner at this level might not know (0 to 3 items, usually few since it stays simple).`;

    let result;
    try {
      result = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: "Start the welcome chat." }] }],
        config: {
          systemInstruction: prompt,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              context_fr: { type: Type.STRING },
              reply_en: { type: Type.STRING },
              reply_fr: { type: Type.STRING },
              hard_words: {
                type: Type.ARRAY,
                items: { type: Type.OBJECT, properties: { word: { type: Type.STRING }, fr: { type: Type.STRING } }, required: ["word", "fr"] },
              },
            },
            required: ["context_fr", "reply_en", "reply_fr", "hard_words"],
          },
          temperature: 1.0,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
    } catch (e) {
      console.error("welcomeOpening error", e);
      throw new HttpsError("internal", `Welcome: ${e.message}`);
    }
    const parsed = JSON.parse(result.text);

    let ttsResponse;
    try {
      [ttsResponse] = await ttsClient.synthesizeSpeech({
        input: { text: parsed.reply_en },
        voice: resolveVoice(request.data?.voice),
        audioConfig: { audioEncoding: "MP3", speakingRate: resolveRate(request.data?.speakingRate) },
      });
    } catch (e) {
      console.error("TTS error", e);
      throw new HttpsError("internal", `TTS: ${e.message}`);
    }

    return {
      context_fr: parsed.context_fr,
      reply_en: parsed.reply_en,
      reply_fr: parsed.reply_fr,
      hard_words: parsed.hard_words ?? [],
      replyAudioBase64: Buffer.from(ttsResponse.audioContent).toString("base64"),
    };
  }
);

// Expression du jour : une expression/idiome utile, ancrée sur le profil, renouvelée chaque jour.
exports.dailyExpression = onCall(
  { region: "europe-west1", secrets: [GEMINI_API_KEY], memory: "256MiB", timeoutSeconds: 20, maxInstances: 2 },
  async (request) => {
    const { level = "B1", interests = [], goals = [], job = null, seed = "" } = request.data || {};

    const bits = [];
    if (job) bits.push(`job: ${job}`);
    if (interests.length) bits.push(`interests: ${interests.join(", ")}`);
    if (goals.length) bits.push(`goals: ${goals.join(", ")}`);
    const profileLine = bits.length
      ? `Tailor it to this learner when relevant (${bits.join("; ")}) — e.g. meeting/office expressions for someone targeting work English.`
      : `Pick a broadly useful everyday expression.`;

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    const prompt = `Give ONE useful English expression or idiom a French learner would love to know — natural, commonly used by native speakers, not textbook-stiff.
${profileLine}
Pick a DIFFERENT one each time; vary register and theme. Keep it doable for their level.${levelBlock(level)}
Respond ONLY with JSON:
- "en": the expression itself (short, a few words).
- "fr": its natural French meaning/translation.
- "example_en": one short natural example sentence using it.
- "example_fr": the French translation of that example.
Variation token (ignore in output, just use it to vary): ${seed}`;

    try {
      const r = await genWithRetry(ai, {
        attemptTimeoutMs: 8000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: "Give today's expression." }] }],
        config: {
          systemInstruction: prompt,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              en: { type: Type.STRING },
              fr: { type: Type.STRING },
              example_en: { type: Type.STRING },
              example_fr: { type: Type.STRING },
            },
            required: ["en", "fr", "example_en", "example_fr"],
          },
          temperature: 1.15,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
      return JSON.parse(r.text);
    } catch (e) {
      console.error("dailyExpression error", e);
      throw new HttpsError("internal", `Expression: ${e.message}`);
    }
  }
);

// Fiche de prononciation d'un mot : explication FR + phonétique + audio modèle.
exports.wordCoaching = onCall(
  { region: "europe-west1", secrets: [GEMINI_API_KEY], memory: "256MiB", timeoutSeconds: 25, maxInstances: 3 },
  async (request) => {
    const { word = "" } = request.data || {};
    if (!word || typeof word !== "string") throw new HttpsError("invalid-argument", "word manquant");

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    const prompt = `You help a FRENCH speaker pronounce an English word. Word: "${word}".
Respond ONLY with JSON:
- "ipa": the IPA transcription, US English, with slashes (e.g. "/ʃuːt/").
- "meaning_fr": a very short French meaning (a few words).
- "how_to_fr": 2 to 3 sentences IN FRENCH explaining concretely HOW to pronounce this word right — position de la bouche/langue, découpage en syllabes, le(s) son(s) difficile(s) pour un francophone. Pratique et imagé, jamais théorique. Tutoie.
- "trap_fr": one short French sentence naming THE most common French-speaker mistake on this exact word (ce qu'il ne faut PAS faire).
- "situation_title_fr": 2 to 4 words IN FRENCH naming a concrete, everyday situation where this word naturally fits (e.g. "Une promenade", "Au restaurant", "Un imprévu").
- "situation_fr": 1 to 2 sentences IN FRENCH describing the situation and asking the user to SAY something in English using the word (e.g. "Tu racontes ta promenade à un ami. Dis en anglais que tu as traversé un parc. Utilise « ${word} » dans ta réponse."). Tutoie.
- "starter_en": a short English sentence beginning (2 to 4 words) ending with "…" to help the user start (e.g. "I walked…"). It must NOT already contain the target word.
- "example_en": one short, natural English sentence (5 to 9 words) that correctly uses the word "${word}" (e.g. "I walked through a park.").
- "example_fr": the French translation of example_en.`;

    let coaching;
    try {
      const r = await genWithRetry(ai, {
        attemptTimeoutMs: 10000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `Coach the word "${word}".` }] }],
        config: {
          systemInstruction: prompt,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              ipa: { type: Type.STRING },
              meaning_fr: { type: Type.STRING },
              how_to_fr: { type: Type.STRING },
              trap_fr: { type: Type.STRING },
              situation_title_fr: { type: Type.STRING },
              situation_fr: { type: Type.STRING },
              starter_en: { type: Type.STRING },
              example_en: { type: Type.STRING },
              example_fr: { type: Type.STRING },
            },
            required: ["ipa", "meaning_fr", "how_to_fr", "trap_fr", "situation_title_fr", "situation_fr", "starter_en", "example_en", "example_fr"],
          },
          temperature: 0.5,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
      coaching = JSON.parse(r.text);
    } catch (e) {
      console.error("wordCoaching error", e);
      throw new HttpsError("internal", `Coaching: ${e.message}`);
    }

    let audioBase64 = "";
    try {
      const [tts] = await ttsClient.synthesizeSpeech({
        input: { text: word },
        voice: resolveVoice(request.data?.voice),
        audioConfig: { audioEncoding: "MP3", speakingRate: 0.9 },
      });
      audioBase64 = Buffer.from(tts.audioContent).toString("base64");
    } catch (e) {
      console.warn("wordCoaching TTS error", e);
    }

    return { ...coaching, audioBase64 };
  }
);

/* ---------------------------------------------------------------------
   assessWordUsage — étape 2 du Labo : évalue la phrase orale de l'utilisateur.
   Transcrit + note la prononciation (phrase libre), puis vérifie via Gemini
   que le mot cible est bien employé dans une phrase correcte.
   --------------------------------------------------------------------- */
exports.assessWordUsage = onCall(
  { region: "europe-west1", secrets: [GEMINI_API_KEY, AZURE_SPEECH_KEY], memory: "512MiB", timeoutSeconds: 30, maxInstances: 3 },
  async (request) => {
    const { word = "", audioBase64 = "" } = request.data || {};
    if (!word || typeof word !== "string") throw new HttpsError("invalid-argument", "word manquant");
    if (!audioBase64) throw new HttpsError("invalid-argument", "audio manquant");
    if (audioBase64.length > MAX_AUDIO_BASE64_LENGTH) throw new HttpsError("invalid-argument", "Audio trop long (garde-fou coût)");

    let wavBuffer;
    try {
      wavBuffer = await convertToWav(audioBase64);
    } catch (e) {
      console.error("ffmpeg error", e);
      throw new HttpsError("internal", "Conversion audio échouée");
    }

    // Prononciation + transcription (sans texte de référence : phrase libre)
    let pa = null;
    try {
      pa = await assessPronunciation(wavBuffer, AZURE_SPEECH_KEY.value());
    } catch (e) {
      console.error("Azure PA error", e);
    }
    const transcript = pa?.azureText ?? "";
    const pronScore = pa ? Math.round(pa.pronScore) : null;

    if (!transcript) {
      return { pronScore, transcript: "", wordUsed: false, sentenceOk: false, feedback_fr: "Je n'ai rien entendu de clair — réessaie en parlant un peu plus fort.", correction: null };
    }

    // Le mot est-il employé, et la phrase est-elle correcte ?
    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    let check;
    try {
      const r = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `Target word: "${word}". Learner said (transcribed): "${transcript}"` }] }],
        config: {
          systemInstruction: `A French learner had to use the English word "${word}" in a spoken English sentence. You are given a transcription of what they said. Judge it fairly and respond ONLY with JSON:
- "word_used": true if their sentence actually contains and correctly uses the target word "${word}" (a normal inflected form counts), false otherwise.
- "sentence_ok": true if their sentence is grammatically correct and makes sense in English, false otherwise.
- "feedback_fr": 1 to 2 sentences EN FRANÇAIS, bienveillant mais honnête. Si le mot cible manque, signale-le gentiment. S'il y a une vraie erreur, nomme-la et donne la bonne formulation entre guillemets. Si tout est bon, félicite sincèrement. Ne félicite jamais une phrase fausse. Tutoie.
- "correction": an object for a red/green display of THEIR sentence:
  - "has_errors": true if the sentence has any real error.
  - "original": their sentence split into word tokens {text, wrong}, wrong=true only on incorrect words. Keep every word, in order.
  - "corrected": a correct, natural version staying as CLOSE as possible to what they said, split into {text, changed}, changed=true on modified/added words. If has_errors is false, "corrected" equals "original" with all changed=false.
  Attach punctuation to the adjacent word within its token.
Note: the transcription may contain minor recognition errors — don't penalize obvious transcription artifacts as if they were the learner's mistakes.`,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              word_used: { type: Type.BOOLEAN },
              sentence_ok: { type: Type.BOOLEAN },
              feedback_fr: { type: Type.STRING },
              correction: {
                type: Type.OBJECT,
                properties: {
                  has_errors: { type: Type.BOOLEAN },
                  original: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { text: { type: Type.STRING }, wrong: { type: Type.BOOLEAN } }, required: ["text", "wrong"] } },
                  corrected: { type: Type.ARRAY, items: { type: Type.OBJECT, properties: { text: { type: Type.STRING }, changed: { type: Type.BOOLEAN } }, required: ["text", "changed"] } },
                },
                required: ["has_errors", "original", "corrected"],
              },
            },
            required: ["word_used", "sentence_ok", "feedback_fr", "correction"],
          },
          temperature: 0.3,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
      check = JSON.parse(r.text);
    } catch (e) {
      console.error("assessWordUsage gemini error", e);
      throw new HttpsError("internal", `Éval: ${e.message}`);
    }

    return {
      pronScore,
      transcript,
      wordUsed: !!check.word_used,
      sentenceOk: !!check.sentence_ok,
      feedback_fr: check.feedback_fr ?? "",
      correction: check.correction ?? null,
    };
  }
);

/* ---------------------------------------------------------------------
   dictionaryEntry — fiche riche pour un mot/expression ajouté au Dictionnaire
   (ex-Favoris) : type, IPA, définition, exemples en contexte, mots proches.
   Générée une fois à l'ajout, mise en cache côté client (Firestore).
   --------------------------------------------------------------------- */
exports.dictionaryEntry = onCall(
  { region: "europe-west1", secrets: [GEMINI_API_KEY], memory: "256MiB", timeoutSeconds: 30, maxInstances: 3 },
  async (request) => {
    const { word = "", fr = "" } = request.data || {};
    if (!word || typeof word !== "string") throw new HttpsError("invalid-argument", "word manquant");

    const ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY.value() });
    const prompt = `You are building a rich dictionary entry for a FRENCH speaker learning English, for the English word or expression: "${word}"${fr ? ` (already known to roughly mean "${fr}" in French)` : ""}.
Respond ONLY with JSON:
- "word_type": one of "nom", "verbe", "adjectif", "adverbe", "expression" — pick "expression" for any multi-word phrase or idiom, otherwise the grammatical type of the single word.
- "ipa": the IPA transcription, US English, with slashes (e.g. "/ʃɒp/").
- "gloss": a very short French gloss (2 to 6 words), like a quick tag under the word (e.g. "boutique, magasin").
- "definition_en": one clear, simple definition IN ENGLISH (1 sentence), at an intermediate learner's level.
- "explanation_fr": 1 to 2 sentences IN FRENCH giving more context or nuance than a bare translation would (when/how it's used). Tutoie.
- "register_tags": an array of 1 to 2 short French tags describing register/frequency (e.g. "Courant", "Plutôt à l'oral", "Familier", "Soutenu").
- "related_words": an array of 3 to 5 short related English words or near-synonyms (single words or short phrases, no translations).
- "examples": an array of EXACTLY 3 objects, each {"category", "en", "fr"}, where "category" is one of "pro" (au travail), "voyage" (en voyage), "quotidien" (vie de tous les jours) — one example per category — "en" is a short natural English sentence (6 to 12 words) that clearly uses "${word}" in that context, and "fr" is its French translation.`;

    let entry;
    try {
      const r = await genWithRetry(ai, {
        attemptTimeoutMs: 12000,
        model: "gemini-3.6-flash",
        contents: [{ role: "user", parts: [{ text: `Dictionary entry for "${word}".` }] }],
        config: {
          systemInstruction: prompt,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              word_type: { type: Type.STRING },
              ipa: { type: Type.STRING },
              gloss: { type: Type.STRING },
              definition_en: { type: Type.STRING },
              explanation_fr: { type: Type.STRING },
              register_tags: { type: Type.ARRAY, items: { type: Type.STRING } },
              related_words: { type: Type.ARRAY, items: { type: Type.STRING } },
              examples: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    category: { type: Type.STRING },
                    en: { type: Type.STRING },
                    fr: { type: Type.STRING },
                  },
                  required: ["category", "en", "fr"],
                },
              },
            },
            required: ["word_type", "ipa", "gloss", "definition_en", "explanation_fr", "register_tags", "related_words", "examples"],
          },
          temperature: 0.5,
          thinkingConfig: { thinkingLevel: "low" },
        },
      });
      entry = JSON.parse(r.text);
    } catch (e) {
      console.error("dictionaryEntry error", e);
      throw new HttpsError("internal", `Dictionnaire: ${e.message}`);
    }

    // Garde-fou : ne garder que des catégories connues (le reste, filtré côté client de toute façon).
    const VALID_CAT = new Set(["pro", "voyage", "quotidien"]);
    const examples = Array.isArray(entry.examples) ? entry.examples.filter((e) => VALID_CAT.has(e?.category)) : [];

    return {
      word_type: entry.word_type,
      ipa: entry.ipa,
      gloss: entry.gloss,
      definition_en: entry.definition_en,
      explanation_fr: entry.explanation_fr,
      register_tags: Array.isArray(entry.register_tags) ? entry.register_tags : [],
      related_words: Array.isArray(entry.related_words) ? entry.related_words : [],
      examples,
    };
  }
);


Object.assign(exports, require("./learningPath"));
Object.assign(exports, require("./liveAvatar"));
Object.assign(exports, require("./dailyTalk"));
Object.assign(exports, require("./dailyNews"));
Object.assign(exports, require("./newsSocial"));
