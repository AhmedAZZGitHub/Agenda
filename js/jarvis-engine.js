// js/jarvis-engine.js
// 🤖 Assistant : Gemini comprend la demande, puis l'application exécute les actions (Function Calling & Firebase)
// Aucune règle locale ou regex : toute la compréhension est déléguée directement à l'Intelligence Artificielle

import { database, auth, ref, set, get, remove, update } from "./firebase-config.js";
import { state, getStudentPath, showLoading, hideLoading, formatM, getMon, getSubjectMeta, escapeHtml } from "./state.js?v=21.7";
import { getWeekNumber, shouldShowSession, render, openTimer, setTimerPreset, toggleTimer } from "./calendar.js?v=21.7";
import { loadAdminKPIs, approvePendingAccount } from "./admin.js?v=21.7";
import { askGemini, getAiApiKey } from "./gemini.js?v=21.7";

// État de la synthèse vocale (Audio TTS activé par défaut)
let isJarvisAudioMuted = false;
try {
  const savedMute = localStorage.getItem("jarvis_audio_muted");
  if (savedMute !== null) isJarvisAudioMuted = savedMute === "true";
} catch (e) {}

export function isJarvisMuted() {
  return isJarvisAudioMuted;
}

export function toggleJarvisSpeechMute() {
  isJarvisAudioMuted = !isJarvisAudioMuted;
  localStorage.setItem("jarvis_audio_muted", isJarvisAudioMuted ? "true" : "false");
  if (isJarvisAudioMuted && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  const btns = document.querySelectorAll("#btnJarvisAudioToggle, #btnJarvisAudioToggleModal");
  btns.forEach((btn) => {
    btn.innerHTML = isJarvisAudioMuted ? "🔇 Voix Coupée" : "🔊 Voix Active";
    btn.classList.toggle("muted", isJarvisAudioMuted);
  });
  return !isJarvisAudioMuted;
}

export function setJarvisOrbState(stateName, statusText) {
  const container = document.getElementById("jarvisOrbContainer");
  const statusEl = document.getElementById("jarvisStatusText");

  if (container) {
    container.classList.remove("jarvis-idle", "jarvis-listening", "jarvis-thinking", "jarvis-speaking");
    container.classList.add(`jarvis-${stateName}`);
  }

  if (statusEl) {
    if (statusText) {
      statusEl.innerHTML = statusText;
    } else {
      switch (stateName) {
        case "listening":
          statusEl.innerHTML = "À L'ÉCOUTE...";
          break;
        case "thinking":
          statusEl.innerHTML = "ANALYSE DE L'ORDRE...";
          break;
        case "speaking":
          statusEl.innerHTML = "TRANSMISSION VOCALE...";
          break;
        default:
          statusEl.innerHTML = "CONNEXION ÉTABLIE // EN ATTENTE";
          break;
      }
    }

    if (stateName === "listening") {
      statusEl.style.color = "#00ffa3";
    } else if (stateName === "thinking") {
      statusEl.style.color = "#818cf8";
    } else {
      statusEl.style.color = "#00f0ff";
    }
  }
}

export function speakJarvisVoice(text) {
  if (isJarvisAudioMuted || !("speechSynthesis" in window) || !text) {
    setJarvisOrbState("idle", "CONNEXION ÉTABLIE // EN ATTENTE");
    return;
  }
  try {
    window.speechSynthesis.cancel(); // Stoppe toute lecture en cours

    const cleanText = text
      .replace(/<[^>]*>/g, " ")
      .replace(/[*#_`~]/g, "")
      .replace(/([0-9]{1,2})h([0-9]{2})/gi, "$1 heures $2")
      .replace(/([0-9]{1,2})h\b/gi, "$1 heures")
      .replace(/\s{2,}/g, " ")
      .trim();

    if (!cleanText) {
      setJarvisOrbState("idle", "CONNEXION ÉTABLIE // EN ATTENTE");
      return;
    }

    const utterance = new SpeechSynthesisUtterance(cleanText);
    utterance.lang = "fr-FR";

    // Calibrage JARVIS : Rapide (1.20x) et ton masculin posé (0.90)
    utterance.rate = 1.20;  // Débit vif et réactif sans bégaiement
    utterance.pitch = 0.90; // Tonalité masculine posée et grave

    // Sélection de la meilleure voix masculine disponible sur le système
    const voices = window.speechSynthesis.getVoices();
    const maleFrenchVoice = voices.find(
      (v) =>
        v.lang.startsWith("fr") &&
        (v.name.includes("Google français") ||
          v.name.includes("Henri") ||
          v.name.includes("Mathieu") ||
          v.name.includes("Paul") ||
          v.name.includes("Thomas") ||
          v.name.includes("Male") ||
          v.name.includes("Natural") ||
          v.name.includes("Claude") ||
          v.name.includes("Antoine")) &&
        !v.name.includes("Female") &&
        !v.name.includes("Julie") &&
        !v.name.includes("Audrey") &&
        !v.name.includes("Denise") &&
        !v.name.includes("Aurelie") &&
        !v.name.includes("Hortense") &&
        !v.name.includes("Brigitte")
    ) || voices.find(
      (v) =>
        v.lang.startsWith("fr") &&
        (v.name.includes("Google") || v.name.includes("Male") || v.name.includes("Henri") || v.name.includes("Paul") || v.name.includes("Thomas"))
    ) || voices.find((v) => v.lang.startsWith("fr"));

    if (maleFrenchVoice) {
      utterance.voice = maleFrenchVoice;
    }

    utterance.onstart = () => {
      setJarvisOrbState("speaking", "TRANSMISSION VOCALE...");
    };

    utterance.onend = () => {
      setJarvisOrbState("idle", "CONNEXION ÉTABLIE // EN ATTENTE");
    };

    utterance.onerror = () => {
      setJarvisOrbState("idle", "CONNEXION ÉTABLIE // EN ATTENTE");
    };

    window.speechSynthesis.speak(utterance);
  } catch (err) {
    console.warn("Synthèse vocale non disponible:", err);
    setJarvisOrbState("idle", "CONNEXION ÉTABLIE // EN ATTENTE");
  }
}

export const speakJarvisResponse = speakJarvisVoice;

// Préchargement asynchrone des voix pour éviter les délais
if (typeof window !== "undefined" && "speechSynthesis" in window) {
  window.speechSynthesis.onvoiceschanged = () => {
    try {
      window.speechSynthesis.getVoices();
    } catch (e) {}
  };
}

// ============================================================
// 1. SCHÉMA D'OUTILS DIRECTS (FUNCTION CALLING GEMINI)
// ============================================================

export const STUDENT_TOOLS_DECLARATIONS = [
  {
    name: "ajouter_seance",
    description: "Ajoute une séance au planning avec la matière, le jour, l'heure exacte et les devoirs.",
    parameters: {
      type: "OBJECT",
      properties: {
        matiere: {
          type: "STRING",
          description: "Nom de la matière (Mathématiques, Sciences Physiques, Sciences SVT, Informatique, Philosophie, Arabe, Français, Anglais, Économie & Gestion, Histoire-Géo, Sport, Option, Étude / Révision). Si non précisée, mettre 'Étude / Révision'.",
        },
        jour: {
          type: "STRING",
          description: "Jour de la séance ('Lundi' à 'Dimanche', 'Aujourd'hui', 'Demain', 'Après-demain').",
        },
        heure_debut: {
          type: "STRING",
          description: "Heure de début EXACTE au format HH:MM (ex: '08:00', '09:00', '10:30', '14:00', '16:00'). Si l'utilisateur dit 8h, heure_debut vaut '08:00'.",
        },
        heure_fin: {
          type: "STRING",
          description: "Heure de fin EXACTE au format HH:MM (ex: '10:00', '12:00', '16:00', '18:00'). Si l'utilisateur dit '8h 10h', heure_fin vaut '10:00'. Si non précisée, calculer heure_debut + 2h.",
        },
        type_lieu: {
          type: "STRING",
          enum: ["À la maison", "En ligne", "Lycée", "Particulier"],
          description: "Type de séance ('À la maison', 'Particulier', 'Lycée' ou 'En ligne').",
        },
        frequence: {
          type: "STRING",
          enum: ["Chaque semaine", "Par quinzaine", "Ce jour seulement"],
          description: "Répétition de la séance.",
        },
        date_specifique: {
          type: "STRING",
          description: "Date exacte YYYY-MM-DD si séance ponctuelle.",
        },
        nom_professeur: {
          type: "STRING",
          description: "Nom de l'enseignant ou du professeur particulier (ex: 'M. Trabelsi', 'Mme Ben Ali').",
        },
        travail_a_faire: {
          type: "STRING",
          description: "STRICTEMENT ET UNIQUEMENT les exercices ou devoirs à faire (ex: 'Série 3 analyse', 'Exercices 1 et 2'). Doit valoir null si aucun travail n'est mentionné. NE JAMAIS METTRE LA COMMANDE D'AJOUT.",
        },
      },
      required: ["matiere", "jour", "heure_debut"],
    },
  },
  {
    name: "consulter_planning_jour",
    description: "Consulte le planning des cours et devoirs d'un jour donné (aujourd'hui, demain, samedi...).",
    parameters: {
      type: "OBJECT",
      properties: {
        jour: {
          type: "STRING",
          description: "Jour ('Aujourd'hui', 'Demain', 'Après-demain', 'Lundi' à 'Dimanche').",
        },
      },
    },
  },
  {
    name: "modifier_devoir_seance",
    description: "Met à jour ou valide les devoirs d'une séance.",
    parameters: {
      type: "OBJECT",
      properties: {
        seance_id_ou_matiere: {
          type: "STRING",
          description: "Nom de la matière ou ID de la séance.",
        },
        nouveau_travail: {
          type: "STRING",
          description: "Nouveaux devoirs / exercices à faire.",
        },
        est_fait: {
          type: "BOOLEAN",
          description: "true si terminé, false sinon.",
        },
      },
      required: ["seance_id_ou_matiere"],
    },
  },
  {
    name: "programmer_examen",
    description: "Planifie un examen (DC, DS, Examen Blanc).",
    parameters: {
      type: "OBJECT",
      properties: {
        matiere: { type: "STRING", description: "Matière de l'épreuve." },
        type_examen: {
          type: "STRING",
          enum: ["Devoir de Contrôle (DC)", "Devoir de Synthèse (DS)", "Examen Blanc"],
          description: "Type de l'examen.",
        },
        date: { type: "STRING", description: "Date de l'examen au format YYYY-MM-DD." },
        programme: { type: "STRING", description: "Programme ou notions au menu." },
      },
      required: ["matiere", "date"],
    },
  },
  {
    name: "regler_minuteur",
    description: "Règle et démarre un minuteur de travail ou révision.",
    parameters: {
      type: "OBJECT",
      properties: {
        heures: { type: "NUMBER", description: "Nombre d'heures (0 si moins d'une heure)." },
        minutes: { type: "NUMBER", description: "Nombre de minutes." },
        demarrer_immediatement: { type: "BOOLEAN", description: "Lancer le décompte immédiatement." },
      },
      required: ["minutes"],
    },
  },
  {
    name: "supprimer_seance",
    description: "Supprime une séance du planning. L'élève confirme ensuite dans une fenêtre.",
    parameters: {
      type: "OBJECT",
      properties: {
        matiere: { type: "STRING", description: "Nom de la matière à supprimer." },
        jour: { type: "STRING", description: "Jour de la séance." },
      },
      required: ["matiere"],
    },
  },
  {
    name: "vider_planning",
    description: "Réinitialise complètement l'emploi du temps de l'élève.",
    parameters: {
      type: "OBJECT",
      properties: {
        confirmation: { type: "BOOLEAN", description: "Confirmation explicite." },
      },
    },
  },
  {
    name: "vider_cours_lycee",
    description: "Supprime tous les cours de lycée uniquement (pour changement d'emploi du temps), en conservant les cours particuliers et devoirs.",
    parameters: {
      type: "OBJECT",
      properties: {
        confirmation: { type: "BOOLEAN", description: "Confirmation explicite." },
      },
    },
  },
];

// Outils exclusifs administrateur
export const ADMIN_TOOLS_DECLARATIONS = [
  {
    name: "approuver_demande_compte",
    description: "Valide une demande d'inscription en attente. STRICTEMENT RÉSERVÉ ADMIN.",
    parameters: {
      type: "OBJECT",
      properties: {
        email_ou_nom: { type: "STRING", description: "Email ou nom de la personne à valider." },
      },
      required: ["email_ou_nom"],
    },
  },
  {
    name: "refuser_ou_supprimer_compte",
    description: "Supprime un compte utilisateur et ses données. STRICTEMENT RÉSERVÉ ADMIN.",
    parameters: {
      type: "OBJECT",
      properties: {
        user_uid_ou_email: { type: "STRING", description: "UID ou email du compte à supprimer." },
      },
      required: ["user_uid_ou_email"],
    },
  },
  {
    name: "activer_option_ia_compte",
    description: "Active ou désactive l'IA pour un compte. STRICTEMENT RÉSERVÉ ADMIN.",
    parameters: {
      type: "OBJECT",
      properties: {
        user_uid_ou_email: { type: "STRING", description: "UID ou email de l'élève." },
        statut: { type: "BOOLEAN", description: "true pour activer, false pour désactiver." },
      },
      required: ["user_uid_ou_email", "statut"],
    },
  },
  {
    name: "publier_annonce_globale",
    description: "Publie une annonce visible par tous les élèves. STRICTEMENT RÉSERVÉ ADMIN.",
    parameters: {
      type: "OBJECT",
      properties: {
        titre: { type: "STRING", description: "Titre de l'annonce." },
        contenu: { type: "STRING", description: "Texte de l'annonce." },
      },
      required: ["titre", "contenu"],
    },
  },
  {
    name: "inspecter_planning_eleve",
    description: "Supervise le tableau de bord d'un élève. STRICTEMENT RÉSERVÉ ADMIN.",
    parameters: {
      type: "OBJECT",
      properties: {
        student_uid_ou_nom: { type: "STRING", description: "UID ou nom de l'élève." },
      },
      required: ["student_uid_ou_nom"],
    },
  },
];

const DAY_NAMES = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];

// Conversion directe string "HH:MM" en minutes
function timeStringToMinutes(str, defaultMin = 8 * 60) {
  const match = String(str || "").match(/(\d{1,2})\s*[h:]?\s*(\d{2})?/i);
  if (!match) return defaultMin;
  const minutes = parseInt(match[1], 10) * 60 + (match[2] ? parseInt(match[2], 10) : 0);
  return minutes >= 0 && minutes <= 24 * 60 ? minutes : defaultMin;
}

const toDateKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const weekdayIndex = (d) => (d.getDay() + 6) % 7; // 0 = lundi
const frenchDate = (d) => d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const normalize = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

/** Date réelle au format AAAA-MM-JJ, ou null si elle est absente ou impossible. */
function parseDateKey(value) {
  const m = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return toDateKey(d) === value ? d : null;
}

/**
 * Traduit « aujourd'hui », « demain », « après-demain », « samedi »… en date réelle.
 * Pour un jour de la semaine : la prochaine fois qu'il revient (aujourd'hui compris).
 */
function resolveDay(dayStr) {
  const low = normalize(dayStr);
  const today = addDays(new Date(), 0);
  if (!low) return { date: today, relative: true };
  if (/(apres|ba3d).*(demain|ghodwa)/.test(low)) return { date: addDays(today, 2), relative: true };
  if (/demain|ghodwa/.test(low)) return { date: addDays(today, 1), relative: true };
  if (/aujourd|lyoum|elyoum/.test(low)) return { date: today, relative: true };
  const patterns = [/lun|thnin/, /mar|tlet/, /mer|arb/, /jeu|khmi/, /ven|jem|jom/, /sam|seb/, /dim|a7ad|had/];
  const index = patterns.findIndex((p) => p.test(low));
  if (index < 0) throw new Error(`Je n'ai pas compris le jour « ${dayStr} ».`);
  return { date: addDays(today, (index - weekdayIndex(today) + 7) % 7), relative: false };
}

/** Deux noms désignent-ils la même matière ? (« Maths » et « Mathématiques », « Physique » et « Physique-Chimie ») */
function sameSubject(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return false;
  return na === nb || getSubjectMeta(a).name === getSubjectMeta(b).name || (na.length > 3 && nb.includes(na));
}

/** Prochaine date (dans les 5 semaines) où la séance a lieu. */
function nextOccurrence(ev) {
  const today = addDays(new Date(), 0);
  for (let i = 0; i < 35; i++) {
    const d = addDays(today, i);
    if (weekdayIndex(d) === ev.day && shouldShowSession(ev, ev.day, getMon(d))) return d;
  }
  return null;
}

/** Ajoute à la liste affichée, sauf si l'écoute Firebase l'a déjà fait (évite les doublons à l'écran). */
function addOnce(list, item) {
  if (!list.some((x) => x.id === item.id)) list.push(item);
}

/** Retrouve UN compte par identifiant, e-mail ou nom. Refuse de choisir au hasard. */
async function findAccount(rawQuery, filter = () => true) {
  const query = normalize(rawQuery);
  if (query.length < 2) throw new Error("Précisez le nom ou l'e-mail du compte.");
  const snap = await get(ref(database, "users"));
  const users = [];
  if (snap.exists()) {
    snap.forEach((child) => {
      const user = { ...child.val(), uid: child.key };
      if (filter(user)) users.push(user);
    });
  }
  const label = (u) => `${u.displayName || "Sans nom"} (${u.email || u.uid})`;
  const exact = users.filter((u) => u.uid === rawQuery || normalize(u.email) === query || normalize(u.displayName) === query);
  const matches = exact.length ? exact : users.filter((u) => normalize(u.email).includes(query) || normalize(u.displayName).includes(query));
  if (!matches.length) throw new Error(`Aucun compte trouvé pour « ${rawQuery} ».`);
  if (matches.length > 1) throw new Error(`Plusieurs comptes correspondent : ${matches.slice(0, 5).map(label).join(", ")}. Précisez l'e-mail.`);
  return { ...matches[0], label: label(matches[0]) };
}

/** Une suppression demandée à l'IA n'est faite qu'après un clic sur « Confirmer ». */
function askConfirmation(title, message, action) {
  window.showStyledConfirm(title, message, "⚠️", async () => {
    try {
      alert(await action());
    } catch (e) {
      alert("Erreur : " + e.message);
    }
  });
  return { succes: true, message: "Confirmez la suppression dans la fenêtre affichée." };
}

// ============================================================
// 2. EXÉCUTION DU FUNCTION CALLING DIRECT
// ============================================================
export async function executeJarvisToolCall(toolName, toolArgs = {}) {
  const profile = state.currentUserProfile || {};
  const isAdmin = profile.role === "admin";
  const requireWrite = () => {
    if (state.isReadOnly) throw new Error("Accès en lecture seule.");
  };
  const requireAdmin = () => {
    if (!isAdmin) throw new Error("🚫 Accès refusé : réservé aux administrateurs.");
  };

  switch (toolName) {
    // 1. AJOUTER UNE SÉANCE
    case "ajouter_seance": {
      requireWrite();
      const { matiere, jour, heure_debut, heure_fin, type_lieu, frequence, date_specifique, travail_a_faire, nom_professeur } = toolArgs;

      const exactDate = parseDateKey(date_specifique);
      const resolved = exactDate ? { date: exactDate, relative: true } : resolveDay(jour);
      const isSingleDay = String(frequence || "").includes("Ce jour") || Boolean(exactDate);
      let targetDate = resolved.date;
      // Séance répétée un jour de la semaine : elle commence dans la semaine affichée à l'écran
      if (!isSingleDay && !resolved.relative && state.currentMonday) targetDate = addDays(state.currentMonday, weekdayIndex(resolved.date));

      const dayIdx = weekdayIndex(targetDate);
      const targetDateKey = toDateKey(targetDate);
      const sMin = timeStringToMinutes(heure_debut, 8 * 60);
      let eMin = timeStringToMinutes(heure_fin, sMin + 120);
      if (eMin <= sMin) eMin = sMin + 120;
      eMin = Math.min(24 * 60, eMin);

      const newId = Date.now().toString() + Math.floor(Math.random() * 1000);
      const type = ["À la maison", "En ligne", "Lycée", "Particulier"].includes(type_lieu) ? type_lieu : "À la maison";
      const sessionObj = {
        id: newId,
        sub: matiere?.trim() || "Étude / Révision",
        day: dayIdx,
        s: sMin,
        e: eMin,
        type,
        freq: isSingleDay ? "Ce jour seulement" : String(frequence || "").includes("quinzaine") ? "Par quinzaine (1 semaine sur 2)" : "Chaque semaine",
        baseWeekParity: getWeekNumber(targetDate) % 2,
        singleDate: isSingleDay ? targetDateKey : null,
        startDate: targetDateKey, // Jamais de séance avant sa date de début
        location: type === "Particulier" ? { address: "Cours Particulier", lat: 36.8065, lng: 10.1815 } : null,
        teacher: nom_professeur || null,
      };

      await set(ref(database, getStudentPath("seances/" + newId)), sessionObj);
      addOnce(state.db, sessionObj);

      let todoMsg = "";
      const todo = typeof travail_a_faire === "string" ? travail_a_faire.trim() : "";
      if (todo.length > 1 && todo.toLowerCase() !== "null") {
        const todoKey = `${newId}_${targetDateKey}`;
        const todoObj = { todo, todoDone: false, date: targetDateKey, sessionId: newId };
        await set(ref(database, getStudentPath(`seances_todos/${todoKey}`)), todoObj);
        state.sessionDateTodos = { ...(state.sessionDateTodos || {}), [todoKey]: todoObj };
        todoMsg = `, travail à faire : ${todo}`;
      }
      render();

      const when = isSingleDay
        ? `le ${frenchDate(targetDate)}`
        : `${sessionObj.freq.includes("quinzaine") ? "un " + DAY_NAMES[dayIdx].toLowerCase() + " sur deux" : "chaque " + DAY_NAMES[dayIdx].toLowerCase()} à partir du ${targetDate.toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}`;
      return { succes: true, message: `${sessionObj.sub} ajouté ${when}, de ${formatM(sMin)} à ${formatM(eMin)} (${type})${todoMsg}.` };
    }

    // 2. CONSULTER PLANNING
    case "consulter_planning_jour": {
      const { date } = resolveDay(toolArgs.jour);
      const dayIdx = weekdayIndex(date);
      const dateKey = toDateKey(date);
      const sessions = (state.db || []).filter((s) => shouldShowSession(s, dayIdx, getMon(date))).sort((a, b) => a.s - b.s);
      const exams = (state.examsDb || []).filter((e) => String(e.date).startsWith(dateKey));

      const lines = [
        ...exams.map((e) => `- Examen : ${e.type} de ${e.sub}`),
        ...sessions.map((s) => {
          const todo = state.sessionDateTodos?.[`${s.id}_${dateKey}`];
          return `- ${s.sub} de ${formatM(s.s)} à ${formatM(s.e)} (${s.type})${todo?.todo ? `, à faire : ${todo.todo}${todo.todoDone ? " (fait)" : ""}` : ""}`;
        }),
      ];
      return {
        succes: true,
        message: lines.length ? `Programme du ${frenchDate(date)} :\n${lines.join("\n")}` : `Rien de prévu le ${frenchDate(date)}.`,
      };
    }

    // 3. MODIFIER DEVOIRS
    case "modifier_devoir_seance": {
      requireWrite();
      const { seance_id_ou_matiere, nouveau_travail, est_fait } = toolArgs;
      const matches = (state.db || []).filter((s) => s.id === seance_id_ou_matiere || sameSubject(seance_id_ou_matiere, s.sub));
      if (!matches.length) throw new Error(`Séance introuvable pour « ${seance_id_ou_matiere} ».`);

      const newText = nouveau_travail?.trim();
      let session = null;
      let dateKey = null;

      if (!newText) {
        // « J'ai fini mes exercices » : on cherche un travail déjà noté pour cette matière
        const ids = new Set(matches.map((s) => s.id));
        const pending = Object.values(state.sessionDateTodos || {})
          .filter((t) => t && ids.has(t.sessionId) && t.todo && Boolean(t.todoDone) !== Boolean(est_fait))
          .sort((a, b) => String(a.date).localeCompare(String(b.date)));
        if (!pending.length) throw new Error(`Aucun travail noté à modifier pour « ${seance_id_ou_matiere} ».`);
        session = matches.find((s) => s.id === pending[0].sessionId);
        dateKey = pending[0].date;
      } else {
        const upcoming = matches
          .map((s) => ({ s, d: nextOccurrence(s) }))
          .filter((x) => x.d)
          .sort((a, b) => a.d - b.d || a.s.s - b.s.s);
        if (!upcoming.length) throw new Error(`Aucune séance à venir pour « ${seance_id_ou_matiere} ».`);
        session = upcoming[0].s;
        dateKey = toDateKey(upcoming[0].d);
      }

      const todoKey = `${session.id}_${dateKey}`;
      const existing = state.sessionDateTodos?.[todoKey] || {};
      const updated = {
        todo: newText || existing.todo,
        todoDone: typeof est_fait === "boolean" ? est_fait : newText ? false : existing.todoDone || false,
        date: dateKey,
        sessionId: session.id,
      };
      await set(ref(database, getStudentPath(`seances_todos/${todoKey}`)), updated);
      state.sessionDateTodos = { ...(state.sessionDateTodos || {}), [todoKey]: updated };
      render();
      return { succes: true, message: `${session.sub}, ${frenchDate(parseDateKey(dateKey))} : ${updated.todo} (${updated.todoDone ? "fait" : "à faire"}).` };
    }

    // 4. PROGRAMMER EXAMEN
    case "programmer_examen": {
      requireWrite();
      const { matiere, type_examen, date, programme } = toolArgs;
      const examDate = parseDateKey(date);
      if (!matiere || !examDate) throw new Error("Précisez la matière et la date de l'examen.");
      const examObj = {
        id: Date.now().toString() + Math.floor(Math.random() * 1000),
        sub: matiere,
        type: type_examen || "Devoir de Contrôle (DC)",
        date,
        desc: programme || "",
      };
      await set(ref(database, getStudentPath("examens/" + examObj.id)), examObj);
      addOnce(state.examsDb, examObj);
      render();
      return { succes: true, message: `${examObj.type} de ${examObj.sub} prévu le ${frenchDate(examDate)}.` };
    }

    // 5. RÉGLER MINUTEUR
    case "regler_minuteur": {
      const total = Math.round((Number(toolArgs.heures) || 0) * 60 + (Number(toolArgs.minutes) || 0)) || 25;
      const h = Math.min(23, Math.floor(total / 60));
      const m = total % 60;
      const start = toolArgs.demarrer_immediatement !== false;
      setTimerPreset(h, m);
      openTimer();
      if (start) toggleTimer();
      return { succes: true, message: `Minuteur réglé sur ${h ? `${h} h ` : ""}${m ? `${m} min` : ""}${start ? " et lancé" : ""}.`.replace("  ", " ") };
    }

    // 6. SUPPRIMER SÉANCE
    case "supprimer_seance": {
      requireWrite();
      const { matiere, jour } = toolArgs;
      let found = (state.db || []).filter((s) => sameSubject(matiere, s.sub));
      if (jour) {
        const dayIdx = weekdayIndex(resolveDay(jour).date);
        found = found.filter((s) => s.day === dayIdx);
      }
      if (!found.length) throw new Error(`Aucune séance de « ${matiere} »${jour ? ` (${jour})` : ""} dans le planning.`);
      const describe = (s) => `${s.sub}, ${DAY_NAMES[s.day].toLowerCase()} ${formatM(s.s)}`;
      if (found.length > 1) throw new Error(`Plusieurs séances correspondent : ${found.map(describe).join(" ; ")}. Précisez le jour, ou supprimez-la depuis le planning.`);
      const target = found[0];
      return askConfirmation("Supprimer la séance", `Supprimer « ${describe(target)} » de toutes les semaines ?`, async () => {
        await remove(ref(database, getStudentPath("seances/" + target.id)));
        state.db = state.db.filter((s) => s.id !== target.id);
        render();
        return `Séance supprimée : ${describe(target)}.`;
      });
    }

    // 7. VIDER PLANNING
    case "vider_planning": {
      requireWrite();
      return askConfirmation("Vider tout le planning", "Toutes vos séances et tous les exercices notés seront définitivement supprimés.", async () => {
        await remove(ref(database, getStudentPath("seances")));
        await remove(ref(database, getStudentPath("seances_todos")));
        state.db = [];
        state.sessionDateTodos = {};
        render();
        return "Le planning a été vidé.";
      });
    }

    // 7b. VIDER COURS LYCÉE (même fenêtre de confirmation que le bouton du planning)
    case "vider_cours_lycee": {
      requireWrite();
      window.clearLyceeData();
      return { succes: true, message: "Suivez la fenêtre affichée pour les cours de lycée." };
    }

    // ============================================================
    // --- ACTIONS ADMINISTRATEUR STRICTES ---
    // ============================================================
    case "approuver_demande_compte": {
      requireAdmin();
      const user = await findAccount(toolArgs.email_ou_nom, (u) => u.status === "pending");
      const roleDowngraded = await approvePendingAccount(user.uid);
      await loadAdminKPIs();
      return { succes: true, message: `Compte de ${user.label} validé${roleDowngraded ? " comme élève (rôle administrateur non accordé)" : ""}.` };
    }

    case "refuser_ou_supprimer_compte": {
      requireAdmin();
      const user = await findAccount(toolArgs.user_uid_ou_email);
      if (user.uid === state.currentUser?.uid) throw new Error("Vous ne pouvez pas supprimer votre propre compte.");
      return askConfirmation("Supprimer le compte", `Supprimer définitivement ${user.label} et toutes ses données ?`, async () => {
        await remove(ref(database, `users/${user.uid}`));
        await remove(ref(database, `student_data/${user.uid}`));
        if (user.parentLinkCode) await remove(ref(database, `parent_codes/${user.parentLinkCode}`));
        await loadAdminKPIs();
        return `Compte supprimé : ${user.label}.`;
      });
    }

    case "activer_option_ia_compte": {
      requireAdmin();
      const user = await findAccount(toolArgs.user_uid_ou_email);
      const enabled = Boolean(toolArgs.statut);
      await update(ref(database, `users/${user.uid}`), { tutorAiEnabled: enabled });
      await loadAdminKPIs();
      return { succes: true, message: `Tuteur IA ${enabled ? "activé" : "désactivé"} pour ${user.label}.` };
    }

    case "publier_annonce_globale": {
      requireAdmin();
      const { titre, contenu } = toolArgs;
      if (!titre || !contenu) throw new Error("Précisez le titre et le texte de l'annonce.");
      const newId = Date.now().toString();
      await set(ref(database, `system_config/announcements/${newId}`), {
        id: newId,
        title: titre,
        content: contenu,
        date: new Date().toLocaleDateString("fr-FR"),
        author: profile.displayName || "Admin",
      });
      return { succes: true, message: `Annonce « ${titre} » publiée.` };
    }

    case "inspecter_planning_eleve": {
      requireAdmin();
      const user = await findAccount(toolArgs.student_uid_ou_nom, (u) => u.role !== "parent");
      await window.inspectStudentByAdmin(user.uid);
      return { succes: true, message: `Planning de ${user.label} affiché.` };
    }

    default:
      throw new Error(`Action inconnue : « ${toolName} ».`);
  }
}

// ============================================================
// 3. ENVOI DE LA DEMANDE À GEMINI
// ============================================================
export async function executeJarvisCommand(rawUserText) {
  const text = (rawUserText || "").trim();
  if (!text) {
    alert("Veuillez d'abord prononcer ou saisir une commande.");
    return;
  }
  if (!getAiApiKey()) {
    window.openAiSettingsModal();
    alert("Enregistrez d'abord votre clé Google Gemini.");
    return;
  }

  showLoading("JARVIS exécute...");
  setJarvisOrbState("thinking", "ANALYSE DE L'ORDRE...");
  const feedbackBox = document.getElementById("aiFeedbackBox");
  const transcriptEl = document.getElementById("jarvisLiveTranscript");
  const isAdmin = state.currentUserProfile?.role === "admin";
  let answer = "";

  try {
    const now = new Date();
    const nextDays = Array.from({ length: 8 }, (_, i) => addDays(now, i))
      .map((d) => `${DAY_NAMES[weekdayIndex(d)]} ${toDateKey(d)}`)
      .join(", ");
    const system = `Tu es l'assistant d'un agenda de lycéens tunisiens préparant le bac. Tu comprends le français, l'arabe et le tunisien (derja, arabizi).
Maintenant : ${DAY_NAMES[weekdayIndex(now)]} ${toDateKey(now)}, ${formatM(now.getHours() * 60 + now.getMinutes())}. Prochains jours : ${nextDays}.
Rôle de l'utilisateur : ${isAdmin ? "administrateur" : "élève"}.
Appelle un outil par action demandée (plusieurs outils si la phrase contient plusieurs actions). N'invente jamais une matière, une date ou un compte : s'il manque une information indispensable, pose une question courte. Pour une séance unique (« demain », « ce samedi »), fréquence « Ce jour seulement » ; « tous les… » ou « chaque… », « Chaque semaine ».
Sans outil adapté, réponds en une ou deux phrases, sans markdown.`;

    const result = await askGemini({
      system,
      contents: [{ role: "user", parts: [{ text }] }],
      tools: isAdmin ? STUDENT_TOOLS_DECLARATIONS.concat(ADMIN_TOOLS_DECLARATIONS) : STUDENT_TOOLS_DECLARATIONS,
    });

    if (result.calls.length) {
      // On attend le vrai résultat de chaque action avant de l'annoncer
      const messages = [];
      for (const call of result.calls) {
        try {
          messages.push((await executeJarvisToolCall(call.name, call.args || {})).message);
        } catch (e) {
          messages.push(`⚠️ ${e.message}`);
        }
      }
      answer = messages.join("\n");
    } else {
      answer = result.text;
    }
  } catch (err) {
    console.error("Erreur assistant:", err);
    answer = `⚠️ ${err.message}`;
  }

  hideLoading();
  speakJarvisVoice(answer.replace(/⚠️/g, ""));
  const answerHtml = escapeHtml(answer).replace(/\n/g, "<br>");

  if (feedbackBox) {
    feedbackBox.style.display = "block";
    feedbackBox.style.background = "#0f172a";
    feedbackBox.style.color = "#f8fafc";
    feedbackBox.style.border = "1.5px solid #38bdf8";
    feedbackBox.style.boxShadow = "0 8px 24px rgba(56, 189, 248, 0.25)";

    const headerTitle = isAdmin ? "🛡️ JARVIS Copilote Admin" : "🎙️ Assistant IA Baccalauréat";

    feedbackBox.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid rgba(56,189,248,0.3); padding-bottom:6px;">
          <span style="font-size:13.5px; font-weight:800; color:#38bdf8; display:flex; align-items:center; gap:6px;">
            ${headerTitle}
          </span>
          <button type="button" id="btnJarvisAudioToggle" onclick="window.toggleJarvisSpeechMute()" style="background:rgba(56,189,248,0.15); color:#38bdf8; border:1px solid #38bdf8; padding:3px 8px; border-radius:6px; font-size:11px; cursor:pointer; font-weight:700;">
            ${isJarvisAudioMuted ? "🔇 Voix Coupée" : "🔊 Voix Active"}
          </button>
        </div>
        <div style="font-size:13px; line-height:1.5; color:#e2e8f0;">
          ${answerHtml}
        </div>
      </div>
    `;
  }

  // Mise à jour de la zone de transcription HUD directe
  if (transcriptEl) {
    transcriptEl.style.display = "block";
    transcriptEl.innerHTML = `
      <div class="user-text">🗣️ <b>Ordre :</b> ${escapeHtml(text)}</div>
      <div class="jarvis-text">🤖 <b>JARVIS :</b> ${answerHtml}</div>
    `;
  }

  return answer;
}

// ============================================================
// 4. CONTRÔLEURS DE LA MODALE EXCLUSIVE JARVIS ADMIN
// ============================================================
let isJarvisAdminRecording = false;

export function openJarvisAdminModal() {
  const profile = state.currentUserProfile || {};
  const email = (state.currentUser?.email || profile.email || "").toLowerCase().trim();
  const isAdmin =
    profile.role === "admin" ||
    email === "ahmedazzouzi72@gmail.com" ||
    email === "admin@agenda.tn" ||
    email === "admin@planningbac.tn";

  if (!isAdmin) {
    if (confirm("🤖 JARVIS Suprême est la console de commandement vocal réservée à l'Administrateur.\n\nSouhaitez-vous vous connecter avec vos identifiants Administrateur ?")) {
      window.showAuthModal();
    }
    return;
  }

  const pendingEl = document.getElementById("jarvisPendingCount");
  if (pendingEl) {
    const pendingList = (state.allUsersCache || []).filter((u) => u.status === "pending");
    pendingEl.innerText = pendingList.length;
  }

  setJarvisOrbState("idle", "CONNEXION ÉTABLIE // EN ATTENTE");
  window.openModal("jarvisAdminModal");
}

export function closeJarvisAdminModal() {
  stopJarvisAdminRecording();
  if (window.speechSynthesis) window.speechSynthesis.cancel();
  window.closeModal("jarvisAdminModal");
}

export function toggleJarvisAdminRecording() {
  if (isJarvisAdminRecording) {
    stopJarvisAdminRecording();
  } else {
    startJarvisAdminRecording();
  }
}

export function startJarvisAdminRecording() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) return alert("Reconnaissance vocale non supportée sur ce navigateur.");

  const input = document.getElementById("jarvisAdminInput");
  const transcriptEl = document.getElementById("jarvisLiveTranscript");

  try {
    const rec = new SpeechRecognition();
    rec.lang = "fr-FR";
    rec.continuous = false;
    rec.interimResults = true;

    let finalTranscript = "";

    rec.onstart = () => {
      isJarvisAdminRecording = true;
      finalTranscript = "";
      setJarvisOrbState("listening", "À L'ÉCOUTE DE VOS ORDRES...");
    };

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; ++i) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript + " ";
        } else {
          interim += event.results[i][0].transcript;
        }
      }
      const combined = (finalTranscript + interim).trim();
      if (input && combined) {
        input.value = combined;
      }
      if (transcriptEl && combined) {
        transcriptEl.style.display = "block";
        transcriptEl.innerHTML = `<div class="user-text">🗣️ <b>Dictée :</b> ${escapeHtml(combined)}</div>`;
      }
    };

    rec.onerror = () => {
      stopJarvisAdminRecording();
    };

    rec.onend = () => {
      stopJarvisAdminRecording();
      if (input && input.value.trim()) {
        executeJarvisAdminCommandDirect();
      }
    };

    rec.start();
    window._jarvisAdminRec = rec;
  } catch (e) {
    console.warn("JARVIS Admin voice error:", e);
  }
}

export function stopJarvisAdminRecording() {
  isJarvisAdminRecording = false;
  if (window._jarvisAdminRec) {
    try {
      window._jarvisAdminRec.stop();
    } catch (e) {}
    window._jarvisAdminRec = null;
  }
}

export async function executeJarvisAdminCommandDirect() {
  const input = document.getElementById("jarvisAdminInput");
  const rawText = input ? input.value.trim() : "";
  if (!rawText) return;

  setJarvisOrbState("thinking", "ANALYSE DE L'ORDRE VIA GEMINI...");
  const transcriptEl = document.getElementById("jarvisLiveTranscript");
  if (transcriptEl) {
    transcriptEl.style.display = "block";
    transcriptEl.innerHTML = `<div class="user-text">⚡ <b>Ordre en cours :</b> ${escapeHtml(rawText)}</div>`;
  }

  await executeJarvisCommand(rawText);
}

// Bindings globaux
window.setJarvisOrbState = setJarvisOrbState;
window.speakJarvisVoice = speakJarvisVoice;
window.speakJarvisResponse = speakJarvisVoice;
window.executeJarvisCommand = executeJarvisCommand;
window.toggleJarvisSpeechMute = toggleJarvisSpeechMute;
window.openJarvisAdminModal = openJarvisAdminModal;
window.closeJarvisAdminModal = closeJarvisAdminModal;
window.toggleJarvisAdminRecording = toggleJarvisAdminRecording;
window.executeJarvisAdminCommandDirect = executeJarvisAdminCommandDirect;
