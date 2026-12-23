// js/repartition.js
// Module Objectifs Multi-Échelles & Défis Tactiques (Jour / Mois / Séance)
// Vue Répartition avec synchronisation Firebase & Moteur d'Alertes continu

import { database, ref, set, update, remove, onValue } from "./firebase-config.js";
import { state, escapeHtml, escapeJs } from "./state.js?v=21.5";
import { sendAppNotification, showInAppToast } from "./notifications.js?v=21.5";

// Cache des notifications déjà envoyées pour éviter le spam
const sentGoalAlerts = new Set();
let goalsDeadlineInterval = null;
let activeGoalsListener = null;

// Initialiser le stockage des objectifs dans state s'il n'existe pas
if (!state.repartitionGoals) {
  state.repartitionGoals = [];
}
if (!state.goalsScopeFilter) {
  state.goalsScopeFilter = "all"; // 'all', 'jour', 'mois', 'seance'
}

/**
 * Récupère l'identifiant de l'élève actif ou invité
 */
export function getGoalsUid() {
  return state.activeStudentUid || (state.currentUser && state.currentUser.uid) || "guest_demo";
}

/**
 * Sauvegarde locale de sécurité
 */
function saveGoalsToLocalStorage() {
  try {
    const uid = getGoalsUid();
    localStorage.setItem(`repartition_goals_${uid}`, JSON.stringify(state.repartitionGoals || []));
  } catch (e) {
    console.warn("Erreur sauvegarde locale objectifs:", e);
  }
}

/**
 * Chargement local de sécurité
 */
function loadGoalsFromLocalStorage() {
  try {
    const uid = getGoalsUid();
    const raw = localStorage.getItem(`repartition_goals_${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        state.repartitionGoals = parsed;
      }
    }
  } catch (e) {
    console.warn("Erreur chargement local objectifs:", e);
  }
}

/**
 * Attache un écouteur en temps réel sur Firebase : users/${uid}/repartition_goals
 */
export function attachGoalsFirebaseListener(uid) {
  detachGoalsFirebaseListener();
  if (!uid || uid === "guest_demo") {
    loadGoalsFromLocalStorage();
    renderGoals();
    return;
  }

  const goalsRef = ref(database, `users/${uid}/repartition_goals`);
  activeGoalsListener = onValue(
    goalsRef,
    (snapshot) => {
      const list = [];
      if (snapshot.exists()) {
        snapshot.forEach((child) => {
          const val = child.val();
          if (val && typeof val === "object") {
            list.push(val);
          }
        });
      }
      state.repartitionGoals = list;
      saveGoalsToLocalStorage();
      renderGoals();
      checkGoalsDeadlines();
    },
    (err) => {
      console.warn("Erreur écouteur Firebase repartition_goals:", err);
      loadGoalsFromLocalStorage();
      renderGoals();
    }
  );
}

/**
 * Détache l'écouteur en temps réel Firebase
 */
export function detachGoalsFirebaseListener() {
  if (activeGoalsListener) {
    // Fonction d'arrêt renvoyée par onValue() : coupe bien l'écoute de l'élève précédent,
    // même si l'élève actif a déjà changé
    activeGoalsListener();
    activeGoalsListener = null;
  }
}

/**
 * Initialisation principale du système d'objectifs
 */
export function initGoalsSystem() {
  loadGoalsFromLocalStorage();
  const uid = getGoalsUid();
  if (uid && uid !== "guest_demo") {
    attachGoalsFirebaseListener(uid);
  }

  // Démarrage du vérificateur d'échéances en continu (toutes les 30 secondes)
  if (goalsDeadlineInterval) clearInterval(goalsDeadlineInterval);
  goalsDeadlineInterval = setInterval(checkGoalsDeadlines, 30000);

  // Premier rendu
  renderGoals();
  setTimeout(checkGoalsDeadlines, 2000);
}

/**
 * Filtre les objectifs par portée (Tous, Jour, Mois, Séance)
 */
export function filterGoalsByScope(scope = "all") {
  state.goalsScopeFilter = scope;
  renderGoals();
}

/**
 * Formate une date d'échéance pour l'affichage ergonomique
 */
function formatDeadlineDisplay(goal) {
  if (!goal.deadlineTimestamp) {
    return { label: "Aucune échéance", badgeClass: "", relativeText: "", isOverdue: false, isUrgent: false };
  }

  const d = new Date(goal.deadlineTimestamp);
  const now = Date.now();
  const diffMs = goal.deadlineTimestamp - now;
  const isOverdue = !goal.completed && diffMs < 0;
  const isUrgent = !goal.completed && diffMs > 0 && diffMs <= 2 * 3600 * 1000;

  const dateStr = d.toLocaleDateString("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const timeStr = d.toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
  });

  let relativeText = "";
  if (goal.completed) {
    relativeText = "✅ Objectif accompli";
  } else if (isOverdue) {
    const overdueMins = Math.abs(Math.round(diffMs / (60 * 1000)));
    if (overdueMins < 60) {
      relativeText = `Dépassé de ${overdueMins} min`;
    } else {
      const h = Math.floor(overdueMins / 60);
      const d = Math.floor(h / 24);
      relativeText = d >= 1 ? `Dépassé de ${d} jour${d > 1 ? "s" : ""}` : `Dépassé de ${h}h`;
    }
  } else if (isUrgent) {
    const remainingMins = Math.max(1, Math.round(diffMs / (60 * 1000)));
    relativeText = `⏳ Reste ${remainingMins} min !`;
  } else {
    const h = Math.floor(diffMs / (3600 * 1000));
    if (h < 24) {
      const m = Math.floor((diffMs % (3600 * 1000)) / (60 * 1000));
      relativeText = `Reste ${h}h ${m}m`;
    } else {
      const days = Math.round(diffMs / (24 * 3600 * 1000));
      relativeText = `Dans ${days} jour${days > 1 ? "s" : ""}`;
    }
  }

  return {
    label: `${dateStr} à ${timeStr}`,
    relativeText,
    isOverdue,
    isUrgent,
  };
}

/**
 * Rend l'ensemble des cartes d'objectifs dans #goalsGridContainer
 */
export function renderGoals() {
  const container = document.getElementById("goalsGridContainer");
  const countPill = document.getElementById("goalsTotalCountPill");
  if (!container) return;

  // Mise à jour de l'état actif des filtres de portée
  const filterBtns = document.querySelectorAll("#goalsScopeFilterGroup .goals-scope-btn, #goalsScopeFilterGroup button");
  filterBtns.forEach((btn) => {
    const bScope = btn.getAttribute("data-scope");
    if (bScope === state.goalsScopeFilter) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });

  const allGoals = state.repartitionGoals || [];
  const currentScope = state.goalsScopeFilter || "all";

  // Filtrage selon la portée choisie, puis tri : objectifs en cours d'abord, échéance la plus proche en premier
  const filteredGoals = allGoals
    .filter((g) => currentScope === "all" || g.scope === currentScope)
    .sort((a, b) => Number(Boolean(a.completed)) - Number(Boolean(b.completed)) || (a.deadlineTimestamp || 0) - (b.deadlineTimestamp || 0));

  // Calcul du nombre de terminés / en cours
  const totalCount = filteredGoals.length;
  const completedCount = filteredGoals.filter((g) => g.completed).length;
  if (countPill) {
    countPill.innerText = `${completedCount}/${totalCount} terminé${completedCount > 1 ? "s" : ""}`;
    if (completedCount === totalCount && totalCount > 0) {
      countPill.style.background = "#dcfce7";
      countPill.style.color = "#15803d";
      countPill.style.borderColor = "#86efac";
    } else {
      countPill.style.background = "rgba(2, 132, 199, 0.12)";
      countPill.style.color = "var(--primary)";
      countPill.style.borderColor = "rgba(2, 132, 199, 0.3)";
    }
  }

  // État vide
  if (filteredGoals.length === 0) {
    const scopeNames = {
      all: "pour le moment",
      jour: "pour aujourd'hui",
      mois: "pour ce mois-ci",
      seance: "pour cette séance",
    };
    container.innerHTML = `
      <div class="goals-empty-state">
        <div class="empty-icon">🎯</div>
        <div class="empty-title">Aucun objectif ${scopeNames[currentScope] || ""}</div>
        <div class="empty-text">
          Créez des objectifs personnalisés avec jauge, étoiles ou compteur de temps pour booster votre productivité.
        </div>
        ${state.isReadOnly ? "" : `<button type="button" class="btn-new-goal-empty" onclick="window.openModalAddGoal()">
          ➕ ${allGoals.length ? "Ajouter un objectif" : "Définir mon premier objectif"}
        </button>`}
      </div>
    `;
    return;
  }

  // Rendu des cartes d'objectifs
  container.innerHTML = "";
  filteredGoals.forEach((goal) => {
    const card = createGoalCardElement(goal);
    container.appendChild(card);
  });
}

/**
 * Crée l'élément DOM d'une carte d'objectif dynamique avec styles Glassmorphism
 */
function createGoalCardElement(goal) {
  const card = document.createElement("div");
  const deadlineInfo = formatDeadlineDisplay(goal);
  const isDone = Boolean(goal.completed);
  const isOverdue = deadlineInfo.isOverdue;
  const isUrgent = deadlineInfo.isUrgent;

  let cardClasses = "goal-card";
  if (isDone) cardClasses += " is-completed";
  if (isOverdue) cardClasses += " is-overdue";
  if (isUrgent) cardClasses += " is-urgent";

  card.className = cardClasses;
  card.id = `goalCard_${goal.id}`;
  card.setAttribute("data-goal-id", goal.id);

  // Badge de portée
  const scopeMeta = {
    jour: { label: "📅 Du Jour", cls: "scope-jour" },
    mois: { label: "🗓️ Du Mois", cls: "scope-mois" },
    seance: { label: "⚡ De la Séance", cls: "scope-seance" },
  };
  const sc = scopeMeta[goal.scope] || { label: "🎯 Défi", cls: "scope-jour" };

  // Badge d'état
  let statusBadgeHtml = "";
  if (isDone) {
    statusBadgeHtml = `<span class="goal-badge goal-badge-done">✅ Terminé</span>`;
  } else if (isOverdue) {
    statusBadgeHtml = `<span class="goal-badge goal-badge-overdue">⚠️ Non accompli / En retard</span>`;
  } else if (isUrgent) {
    statusBadgeHtml = `<span class="goal-badge goal-badge-urgent">⏰ Urgent (< 2h)</span>`;
  } else {
    statusBadgeHtml = `<span class="goal-badge goal-badge-active">⏳ En cours</span>`;
  }

  // Mode de rendu de la progression
  let progressControlHtml = "";
  const mode = goal.displayMode || "percent";

  if (mode === "percent") {
    // Mode Pourcentage (%)
    const pct = Math.min(100, Math.max(0, Math.round(Number(goal.currentValue) || 0)));
    progressControlHtml = `
      <div class="goal-progress-section percent-mode">
        <div class="progress-labels">
          <span class="progress-label-title">Progression</span>
          <span class="progress-value-text" id="goalValText_${escapeHtml(goal.id)}">${pct}%</span>
        </div>
        <div class="goal-neon-bar-track">
          <div class="goal-neon-bar-fill" id="goalBarFill_${escapeHtml(goal.id)}" style="width: ${pct}%;"></div>
        </div>
        <div class="goal-percent-slider-wrap">
          <input type="range" class="goal-slider" min="0" max="100" step="5" value="${pct}" 
            oninput="window.handleGoalPercentInput('${escapeJs(goal.id)}', this.value)"
            onchange="window.handleGoalPercentCommit('${escapeJs(goal.id)}', this.value)" />
          <div class="goal-quick-steps">
            <button type="button" class="btn-step" onclick="window.adjustGoalPercent('${escapeJs(goal.id)}', 25)">+25%</button>
            <button type="button" class="btn-step" onclick="window.adjustGoalPercent('${escapeJs(goal.id)}', 50)">+50%</button>
            <button type="button" class="btn-step btn-step-full" onclick="window.adjustGoalPercent('${escapeJs(goal.id)}', 100)">100% ★</button>
          </div>
        </div>
      </div>
    `;
  } else if (mode === "stars") {
    // Mode Étoiles (1 à 5 ★)
    const currentStars = Math.min(5, Math.max(0, Math.round(Number(goal.currentValue) || 0)));
    const targetStars = Math.min(5, Math.max(1, Math.round(Number(goal.targetValue) || 5)));

    let starsHtml = "";
    for (let i = 1; i <= targetStars; i++) {
      const activeClass = i <= currentStars ? "star-active" : "";
      starsHtml += `
        <button type="button" class="goal-star-btn ${activeClass}" 
          onclick="window.handleGoalStarClick('${escapeJs(goal.id)}', ${i})"
          title="${i}/${targetStars} étoiles">
          ★
        </button>
      `;
    }

    progressControlHtml = `
      <div class="goal-progress-section stars-mode">
        <div class="progress-labels">
          <span class="progress-label-title">Maîtrise & validation</span>
          <span class="progress-value-text" id="goalValText_${escapeHtml(goal.id)}">${currentStars} / ${targetStars} ★</span>
        </div>
        <div class="goal-stars-row">
          ${starsHtml}
        </div>
      </div>
    `;
  } else if (mode === "time") {
    // Mode Répartition du Temps (minutes)
    const curMins = Math.max(0, Math.round(Number(goal.currentValue) || 0));
    const targetMins = Math.max(1, Math.round(Number(goal.targetValue) || 120));
    const pct = Math.min(100, Math.round((curMins / targetMins) * 100));

    const curFormatted = formatMinutesToHours(curMins);
    const targetFormatted = formatMinutesToHours(targetMins);

    progressControlHtml = `
      <div class="goal-progress-section time-mode">
        <div class="progress-labels">
          <span class="progress-label-title">Temps consacré</span>
          <span class="progress-value-text" id="goalValText_${escapeHtml(goal.id)}">
            <b>${curFormatted}</b> / ${targetFormatted} (${pct}%)
          </span>
        </div>
        <div class="goal-neon-bar-track">
          <div class="goal-neon-bar-fill" id="goalBarFill_${escapeHtml(goal.id)}" style="width: ${pct}%;"></div>
        </div>
        <div class="goal-time-quick-actions">
          <button type="button" class="btn-time-step" onclick="window.addGoalMinutes('${escapeJs(goal.id)}', 15)">+15 min</button>
          <button type="button" class="btn-time-step" onclick="window.addGoalMinutes('${escapeJs(goal.id)}', 30)">+30 min</button>
          <button type="button" class="btn-time-step" onclick="window.addGoalMinutes('${escapeJs(goal.id)}', 60)">+1h</button>
          <button type="button" class="btn-time-step btn-step-full" onclick="window.addGoalMinutes('${escapeJs(goal.id)}', ${Math.max(0, targetMins - curMins)})">Max ✓</button>
        </div>
      </div>
    `;
  }

  card.innerHTML = `
    <!-- EN-TÊTE DE LA CARTE -->
    <div class="goal-card-header">
      <div class="goal-badges-wrap">
        <span class="goal-scope-pill ${sc.cls}">${sc.label}</span>
        ${goal.subject ? `<span class="goal-subject-tag">📚 ${escapeHtml(goal.subject)}</span>` : ""}
        ${statusBadgeHtml}
      </div>
      <div class="goal-actions-dropdown">
        <button type="button" class="btn-goal-delete" onclick="window.confirmDeleteGoal('${escapeJs(goal.id)}')" title="Supprimer cet objectif">
          🗑️
        </button>
      </div>
    </div>

    <!-- CORPS DE LA CARTE : CHECKBOX + TITRE -->
    <div class="goal-card-body">
      <label class="goal-check-label" title="${isDone ? 'Marquer comme non terminé' : 'Marquer comme accompli'}">
        <input type="checkbox" class="goal-checkbox" ${isDone ? "checked" : ""} 
          onchange="window.handleGoalCheckToggle('${escapeJs(goal.id)}', this.checked)" />
        <span class="goal-check-custom">
          <svg class="check-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="20 6 9 17 4 12"></polyline>
          </svg>
        </span>
      </label>
      <div class="goal-title-wrap">
        <h4 class="goal-title ${isDone ? 'is-strikethrough' : ''}">${escapeHtml(goal.title)}</h4>
      </div>
    </div>

    <!-- CONTRÔLE INTERACTIF DE PROGRESSION -->
    ${progressControlHtml}

    <!-- PIED DE CARTE : DEADLINE & COMPTE À REBOURS -->
    <div class="goal-card-footer">
      <div class="goal-deadline-info ${isOverdue ? 'overdue-text' : isUrgent ? 'urgent-text' : ''}">
        <span class="deadline-icon">${isDone ? "🎉" : isOverdue ? "⚠️" : isUrgent ? "⏰" : "🗓️"}</span>
        <span class="deadline-label">${deadlineInfo.label}</span>
      </div>
      <div class="goal-relative-pill ${isOverdue ? 'pill-overdue' : isUrgent ? 'pill-urgent' : isDone ? 'pill-done' : ''}">
        ${deadlineInfo.relativeText}
      </div>
    </div>
  `;

  // Parent en consultation : tout est visible, rien n'est modifiable
  if (state.isReadOnly) {
    card.querySelectorAll("button, input").forEach((el) => (el.disabled = true));
    card.querySelector(".btn-goal-delete")?.remove();
  }

  return card;
}

/** Bloque toute modification en lecture seule (compte parent). */
function isGoalEditBlocked() {
  if (!state.isReadOnly) return false;
  alert("Accès en lecture seule.");
  return true;
}

/**
 * Utilitaire pour formater les minutes en "Xh Ym" ou "Xm"
 */
function formatMinutesToHours(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const hours = Math.floor(m / 60);
  const remainingMins = m % 60;
  return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`;
}

/**
 * Clic sur la checkbox d'un objectif : validation immédiate et sauvegarde Firebase
 */
export async function handleGoalCheckToggle(goalId, isChecked) {
  if (isGoalEditBlocked()) return;
  const goal = (state.repartitionGoals || []).find((g) => g.id === goalId);
  if (!goal) return;

  const mode = goal.displayMode || "percent";
  goal.completed = Boolean(isChecked);
  goal.completedAt = isChecked ? Date.now() : null;

  if (isChecked) {
    // Si coché manuellement, on élève la progression au maximum
    if (mode === "percent") {
      goal.currentValue = 100;
    } else if (mode === "stars") {
      goal.currentValue = goal.targetValue || 5;
    } else if (mode === "time") {
      goal.currentValue = goal.targetValue || 120;
    }
  } else {
    // Si décoché, on ramène à zéro ou on garde une valeur inférieure
    if (mode === "percent" && goal.currentValue >= 100) {
      goal.currentValue = 0;
    } else if (mode === "stars" && goal.currentValue >= (goal.targetValue || 5)) {
      goal.currentValue = 0;
    } else if (mode === "time" && goal.currentValue >= (goal.targetValue || 120)) {
      goal.currentValue = 0;
    }
  }

  // Animation visuelle immédiate
  animateGoalValidation(goalId, isChecked);

  // Sauvegarde Firebase asynchrone
  await persistGoalUpdate(goal.id, {
    completed: goal.completed,
    completedAt: goal.completedAt,
    currentValue: goal.currentValue,
  });

  renderGoals();
}

/**
 * Clic sur une étoile : mise à jour et validation automatique si 5/5
 */
export async function handleGoalStarClick(goalId, starIndex) {
  if (isGoalEditBlocked()) return;
  const goal = (state.repartitionGoals || []).find((g) => g.id === goalId);
  if (!goal) return;

  const target = Number(goal.targetValue) || 5;
  const current = Number(goal.currentValue) || 0;

  // Si on re-clique sur la même étoile et que c'est la seule, on toggle vers 0
  let newVal = starIndex;
  if (current === starIndex && starIndex === 1) {
    newVal = 0;
  }

  goal.currentValue = newVal;
  const isNowComplete = newVal >= target;
  goal.completed = isNowComplete;
  goal.completedAt = isNowComplete ? Date.now() : null;

  animateGoalValidation(goalId, isNowComplete);

  await persistGoalUpdate(goal.id, {
    currentValue: goal.currentValue,
    completed: goal.completed,
    completedAt: goal.completedAt,
  });

  renderGoals();
}

/**
 * Interaction en direct sur le curseur pourcentage
 */
export function handleGoalPercentInput(goalId, value) {
  const val = Math.min(100, Math.max(0, parseInt(value, 10) || 0));
  const textEl = document.getElementById(`goalValText_${goalId}`);
  const fillEl = document.getElementById(`goalBarFill_${goalId}`);
  if (textEl) textEl.innerText = `${val}%`;
  if (fillEl) fillEl.style.width = `${val}%`;
}

/**
 * Commit sur le curseur pourcentage (souris relâchée)
 */
export async function handleGoalPercentCommit(goalId, value) {
  if (isGoalEditBlocked()) return;
  const goal = (state.repartitionGoals || []).find((g) => g.id === goalId);
  if (!goal) return;

  const val = Math.min(100, Math.max(0, parseInt(value, 10) || 0));
  goal.currentValue = val;
  const isNowComplete = val >= 100;
  goal.completed = isNowComplete;
  goal.completedAt = isNowComplete ? Date.now() : null;

  animateGoalValidation(goalId, isNowComplete);

  await persistGoalUpdate(goal.id, {
    currentValue: goal.currentValue,
    completed: goal.completed,
    completedAt: goal.completedAt,
  });

  renderGoals();
}

/**
 * Incrément rapide de pourcentage (+25%, +50%, 100%)
 */
export async function adjustGoalPercent(goalId, increment) {
  if (isGoalEditBlocked()) return;
  const goal = (state.repartitionGoals || []).find((g) => g.id === goalId);
  if (!goal) return;

  let val = Number(goal.currentValue) || 0;
  if (increment === 100) {
    val = 100;
  } else {
    val = Math.min(100, val + increment);
  }

  goal.currentValue = val;
  const isNowComplete = val >= 100;
  goal.completed = isNowComplete;
  goal.completedAt = isNowComplete ? Date.now() : null;

  animateGoalValidation(goalId, isNowComplete);

  await persistGoalUpdate(goal.id, {
    currentValue: goal.currentValue,
    completed: goal.completed,
    completedAt: goal.completedAt,
  });

  renderGoals();
}

/**
 * Ajout de minutes pour le mode Temps
 */
export async function addGoalMinutes(goalId, minsToAdd) {
  if (isGoalEditBlocked()) return;
  const goal = (state.repartitionGoals || []).find((g) => g.id === goalId);
  if (!goal) return;

  const target = Number(goal.targetValue) || 120;
  let val = Math.max(0, Number(goal.currentValue) || 0) + Number(minsToAdd);
  if (val > target * 2) val = target * 2; // limite de sécurité

  goal.currentValue = val;
  const isNowComplete = val >= target;
  goal.completed = isNowComplete;
  goal.completedAt = isNowComplete ? Date.now() : null;

  animateGoalValidation(goalId, isNowComplete);

  await persistGoalUpdate(goal.id, {
    currentValue: goal.currentValue,
    completed: goal.completed,
    completedAt: goal.completedAt,
  });

  renderGoals();
}

/**
 * Micro-animation de validation et lueur verte (#34c759)
 */
function animateGoalValidation(goalId, isCompleted) {
  const card = document.getElementById(`goalCard_${goalId}`);
  if (!card) return;

  if (isCompleted) {
    card.classList.add("is-completed");
    card.classList.remove("is-overdue", "is-urgent");
    card.classList.add("animate-success-pop");

    setTimeout(() => {
      card.classList.remove("animate-success-pop");
    }, 800);
  } else {
    card.classList.remove("is-completed");
  }
}

/**
 * Sauvegarde asynchrone et instantanée dans Firebase Realtime Database
 * Chemin Firebase imposé : users/${uid}/repartition_goals/${goalId}
 */
async function persistGoalUpdate(goalId, patch) {
  const uid = getGoalsUid();
  saveGoalsToLocalStorage();

  if (!uid || uid === "guest_demo") return;

  try {
    const goalRef = ref(database, `users/${uid}/repartition_goals/${goalId}`);
    await update(goalRef, {
      ...patch,
      updatedAt: Date.now(),
    });
  } catch (err) {
    console.warn("Erreur sauvegarde update Firebase goal:", err);
    alert("⚠️ Votre progression n'a pas pu être enregistrée en ligne : " + err.message);
  }
}

/**
 * Suppression d'un objectif avec confirmation
 */
export function confirmDeleteGoal(goalId) {
  const goal = (state.repartitionGoals || []).find((g) => g.id === goalId);
  const title = goal ? goal.title : "cet objectif";

  if (window.showStyledConfirm) {
    window.showStyledConfirm(
      "Supprimer l'objectif",
      `Êtes-vous sûr de vouloir supprimer définitivement le défi :\n"${title}" ?`,
      "🗑️",
      () => deleteGoal(goalId)
    );
  } else {
    if (confirm(`Supprimer définitivement l'objectif : "${title}" ?`)) {
      deleteGoal(goalId);
    }
  }
}

/**
 * Exécution de la suppression
 */
export async function deleteGoal(goalId) {
  if (isGoalEditBlocked()) return;
  state.repartitionGoals = (state.repartitionGoals || []).filter((g) => g.id !== goalId);
  saveGoalsToLocalStorage();
  renderGoals();

  const uid = getGoalsUid();
  if (!uid || uid === "guest_demo") return;

  try {
    const goalRef = ref(database, `users/${uid}/repartition_goals/${goalId}`);
    await remove(goalRef);
  } catch (err) {
    console.warn("Erreur suppression Firebase goal:", err);
    alert("⚠️ L'objectif n'a pas pu être supprimé en ligne : " + err.message);
  }
}

/**
 * Ouvre la modale d'ajout d'objectif (#modalAddGoal) avec valeurs par défaut
 */
export function openModalAddGoal() {
  if (isGoalEditBlocked()) return;
  const modal = document.getElementById("modalAddGoal");
  if (!modal) return;

  // Pré-remplissage selon la date/heure actuelle
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const todayStr = `${year}-${month}-${day}`;

  const currentScope = state.goalsScopeFilter === "all" ? "jour" : state.goalsScopeFilter;

  // Sélection de la portée
  const scopeRadios = document.querySelectorAll('input[name="goalScopeInput"]');
  scopeRadios.forEach((r) => {
    r.checked = r.value === currentScope;
  });

  // Réinitialisation des champs
  const titleInput = document.getElementById("goalTitleInput");
  if (titleInput) titleInput.value = "";

  const subjectSelect = document.getElementById("goalSubjectSelect");
  if (subjectSelect) subjectSelect.value = "Général";

  // Mode par défaut : Pourcentage (%)
  const modeRadios = document.querySelectorAll('input[name="goalDisplayModeInput"]');
  modeRadios.forEach((r) => {
    r.checked = r.value === "percent";
  });
  updateGoalTargetInputVisibility("percent");

  // Date et heure limites par défaut
  const dateInput = document.getElementById("goalDeadlineDateInput");
  const timeInput = document.getElementById("goalDeadlineTimeInput");
  if (dateInput) {
    dateInput.min = todayStr;
    dateInput.value = todayStr;
  }
  if (timeInput) timeInput.value = "22:00";

  updateDeadlinePresetsForScope(currentScope);

  if (window.openModal) {
    window.openModal("modalAddGoal");
  } else {
    modal.style.display = "flex";
  }

  setTimeout(() => {
    if (titleInput) titleInput.focus();
  }, 120);
}

/**
 * Ferme la modale d'ajout d'objectif
 */
export function closeModalAddGoal() {
  if (window.closeModal) {
    window.closeModal("modalAddGoal");
  } else {
    const modal = document.getElementById("modalAddGoal");
    if (modal) modal.style.display = "none";
  }
}

/**
 * Ajuste la cible visible selon le mode choisi dans le formulaire
 */
export function onGoalDisplayModeChange(mode) {
  updateGoalTargetInputVisibility(mode);
}

function updateGoalTargetInputVisibility(mode) {
  const targetWrap = document.getElementById("goalTargetValueWrapper");
  const targetLabel = document.getElementById("goalTargetLabel");
  const targetPercentBox = document.getElementById("goalTargetPercentBox");
  const targetStarsBox = document.getElementById("goalTargetStarsBox");
  const targetTimeBox = document.getElementById("goalTargetTimeBox");

  if (!targetWrap) return;

  if (targetPercentBox) targetPercentBox.style.display = mode === "percent" ? "block" : "none";
  if (targetStarsBox) targetStarsBox.style.display = mode === "stars" ? "block" : "none";
  if (targetTimeBox) targetTimeBox.style.display = mode === "time" ? "block" : "none";

  if (targetLabel) {
    if (mode === "percent") targetLabel.innerText = "🎯 Cible : Complétion à 100%";
    if (mode === "stars") targetLabel.innerText = "⭐ Niveau de maîtrise cible :";
    if (mode === "time") targetLabel.innerText = "⏱️ Durée cible à atteindre :";
  }
}

/**
 * Ajuste les suggestions d'échéance selon la portée choisie
 */
export function onGoalScopeChange(scope) {
  updateDeadlinePresetsForScope(scope);
}

function updateDeadlinePresetsForScope(scope) {
  const dateInput = document.getElementById("goalDeadlineDateInput");
  const timeInput = document.getElementById("goalDeadlineTimeInput");
  if (!dateInput || !timeInput) return;

  const now = new Date();
  if (scope === "jour") {
    // Aujourd'hui à 22:00, ou 23:59 s'il est déjà tard
    dateInput.value = toIsoDate(now);
    timeInput.value = now.getHours() >= 21 ? "23:59" : "22:00";
  } else if (scope === "seance") {
    // Dans 2 heures
    const in2h = new Date(now.getTime() + 2 * 3600 * 1000);
    dateInput.value = toIsoDate(in2h);
    timeInput.value = `${String(in2h.getHours()).padStart(2, "0")}:${String(in2h.getMinutes()).padStart(2, "0")}`;
  } else if (scope === "mois") {
    // Dernier jour du mois à 23:59
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    dateInput.value = toIsoDate(lastDay);
    timeInput.value = "23:59";
  }
}

function toIsoDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Utilitaire pour appliquer un titre suggéré
 */
export function applyQuickGoalTitle(txt) {
  const titleInput = document.getElementById("goalTitleInput");
  if (titleInput) {
    titleInput.value = txt;
    titleInput.focus();
  }
}

/**
 * Utilitaire pour sélectionner une durée prédéfinie en minutes
 */
export function setQuickGoalMinutes(mins) {
  const inp = document.getElementById("goalTargetMinutesInput");
  if (inp) inp.value = mins;
  const chipBtns = document.querySelectorAll(".time-preset-chip");
  chipBtns.forEach((btn) => {
    if (parseInt(btn.getAttribute("data-mins"), 10) === mins) {
      btn.classList.add("active");
    } else {
      btn.classList.remove("active");
    }
  });
}

/**
 * Enregistrement d'un nouvel objectif depuis le formulaire
 */
export async function saveNewGoal(event) {
  if (event) event.preventDefault();
  if (isGoalEditBlocked()) return;

  const titleInput = document.getElementById("goalTitleInput");
  const title = (titleInput?.value || "").trim();
  if (!title) {
    if (window.showInAppToast) {
      window.showInAppToast("⚠️ Titre requis", "Veuillez saisir un intitulé pour votre objectif.", "⚠️");
    } else {
      alert("Veuillez saisir un intitulé pour votre objectif.");
    }
    if (titleInput) titleInput.focus();
    return;
  }

  // Récupération de la portée
  const scopeEl = document.querySelector('input[name="goalScopeInput"]:checked');
  const scope = scopeEl ? scopeEl.value : "jour";

  // Récupération de la matière
  const subjectEl = document.getElementById("goalSubjectSelect");
  const subject = subjectEl ? subjectEl.value : "Général";

  // Récupération du mode d'affichage
  const modeEl = document.querySelector('input[name="goalDisplayModeInput"]:checked');
  const displayMode = modeEl ? modeEl.value : "percent";

  // Calcul de la valeur cible
  let targetValue = 100;
  if (displayMode === "percent") {
    targetValue = 100;
  } else if (displayMode === "stars") {
    const starTargetEl = document.getElementById("goalTargetStarsInput");
    targetValue = parseInt(starTargetEl?.value || "5", 10);
  } else if (displayMode === "time") {
    const minsEl = document.getElementById("goalTargetMinutesInput");
    targetValue = Math.min(600, Math.max(15, parseInt(minsEl?.value, 10) || 120));
  }

  // Échéance
  const dateVal = document.getElementById("goalDeadlineDateInput")?.value;
  const timeVal = document.getElementById("goalDeadlineTimeInput")?.value || "22:00";

  let deadlineTimestamp = null;
  let deadlineIso = "";
  if (dateVal) {
    const dateObj = new Date(`${dateVal}T${timeVal}:00`);
    deadlineTimestamp = dateObj.getTime();
    deadlineIso = `${dateVal}T${timeVal}`;
  } else {
    const defaultDate = new Date();
    defaultDate.setHours(22, 0, 0, 0);
    deadlineTimestamp = defaultDate.getTime();
    deadlineIso = defaultDate.toISOString();
  }

  if (deadlineTimestamp <= Date.now()) {
    alert("L'échéance est déjà passée. Choisissez une date et une heure à venir.");
    document.getElementById("goalDeadlineDateInput")?.focus();
    return;
  }

  const goalId = "goal_" + Date.now() + "_" + Math.random().toString(36).substring(2, 6);
  const newGoal = {
    id: goalId,
    title,
    scope,
    subject,
    displayMode,
    targetValue,
    currentValue: 0,
    completed: false,
    completedAt: null,
    deadline: deadlineIso,
    deadlineTimestamp,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  // Ajout immédiat en mémoire locale
  state.repartitionGoals = state.repartitionGoals || [];
  state.repartitionGoals.unshift(newGoal);
  saveGoalsToLocalStorage();

  // Fermeture modale & mise à jour vue
  closeModalAddGoal();
  renderGoals();

  // Notification Toast HUD
  if (window.showInAppToast) {
    window.showInAppToast("🎯 Défi Ajouté !", `"${title}" est maintenant actif dans votre tableau de bord.`, "🚀");
  }

  // Sauvegarde Firebase instantanée sous users/${uid}/repartition_goals/${goalId}
  const uid = getGoalsUid();
  if (uid && uid !== "guest_demo") {
    try {
      const goalRef = ref(database, `users/${uid}/repartition_goals/${goalId}`);
      await set(goalRef, newGoal);
    } catch (err) {
      console.warn("Erreur création Firebase goal:", err);
      alert("⚠️ L'objectif n'a pas pu être enregistré en ligne : " + err.message);
    }
  }
}

/**
 * MOTEUR D'ALERTES ET NOTIFICATIONS DES TÂCHES NON FAITES (CONTINU)
 * Vérifie si un objectif non coché arrive à moins de 2h de son échéance,
 * ou applique le badge "Non accompli / En retard".
 */
export function checkGoalsDeadlines() {
  const goals = state.repartitionGoals || [];
  if (!goals.length) return;

  const now = Date.now();
  const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
  // Rappels pour l'élève lui-même, pas pour le parent ou l'administrateur qui consulte
  const isOwnGoals = !state.isReadOnly && getGoalsUid() === state.currentUser?.uid;

  goals.forEach((goal) => {
    if (goal.completed) return;
    if (!goal.deadlineTimestamp) return;

    const diff = goal.deadlineTimestamp - now;

    // 1. Alerte si moins de 2h avant échéance (et pas encore expirée)
    if (isOwnGoals && diff > 0 && diff <= TWO_HOURS_MS) {
      const notifTag = `goal_alert_2h_${goal.id}`;
      let alreadySent = sentGoalAlerts.has(notifTag);
      try {
        alreadySent ||= localStorage.getItem(`sent_alert_${goal.id}`) === "true"; // une seule fois, même après rechargement
      } catch (e) {}
      if (!alreadySent) {
        sentGoalAlerts.add(notifTag);
        try {
          localStorage.setItem(`sent_alert_${goal.id}`, "true");
        } catch (e) {}

        const title = "⏰ Objectif en attente";
        const body = `N'oubliez pas de finaliser : ${goal.title} !`;

        // Notification Web API + Toast HUD
        if (typeof sendAppNotification === "function") {
          sendAppNotification(title, body, "⏰", notifTag);
        } else if (window.sendAppNotification) {
          window.sendAppNotification(title, body, "⏰", notifTag);
        } else if (window.showInAppToast) {
          window.showInAppToast(title, body, "⏰");
        }
      }
    }
  });

  // Met à jour les badges et le temps restant, sauf pendant une manipulation du curseur
  const page = document.getElementById("statsOverlay");
  if (page?.style.display === "flex" && !page.querySelector(".goal-slider:active")) renderGoals();
}

// BINDINGS GLOBAUX SUR WINDOW POUR L'INTERFACE UTILISATEUR
window.initGoalsSystem = initGoalsSystem;
window.renderGoals = renderGoals;
window.filterGoalsByScope = filterGoalsByScope;
window.openModalAddGoal = openModalAddGoal;
window.closeModalAddGoal = closeModalAddGoal;
window.saveNewGoal = saveNewGoal;
window.onGoalDisplayModeChange = onGoalDisplayModeChange;
window.onGoalScopeChange = onGoalScopeChange;
window.applyQuickGoalTitle = applyQuickGoalTitle;
window.setQuickGoalMinutes = setQuickGoalMinutes;
window.handleGoalCheckToggle = handleGoalCheckToggle;
window.handleGoalStarClick = handleGoalStarClick;
window.handleGoalPercentInput = handleGoalPercentInput;
window.handleGoalPercentCommit = handleGoalPercentCommit;
window.adjustGoalPercent = adjustGoalPercent;
window.addGoalMinutes = addGoalMinutes;
window.confirmDeleteGoal = confirmDeleteGoal;
window.deleteGoal = deleteGoal;
window.checkGoalsDeadlines = checkGoalsDeadlines;
window.attachGoalsFirebaseListener = attachGoalsFirebaseListener;
window.detachGoalsFirebaseListener = detachGoalsFirebaseListener;
