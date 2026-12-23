// js/state.js
// État partagé de l'application et utilitaires généraux

export const state = {
  currentUser: null,
  currentUserProfile: null,
  activeStudentUid: null,
  activeStudentProfile: null,
  isReadOnly: false,
  selectedRegRole: "student",
  activeDataListeners: [],
  allUsersCache: [],
  days: ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"],
  months: ["Janv", "Févr", "Mars", "Avr", "Mai", "Juin", "Juil", "Août", "Sept", "Oct", "Nov", "Déc"],
  layout: localStorage.getItem("app_layout_final") || (window.innerWidth < 768 ? "mobile" : "pc"),
  currentMonday: getMon(new Date()),
  curDayIdx: (new Date().getDay() + 6) % 7,
  db: [],
  examsDb: [],
  userGrades: {},
  bacArchiveData: {},
  sessionDateTodos: {},
  repartitionGoals: [],
  goalsScopeFilter: "all",
  currentTrimester: "trim1",
  currentBacSubjectId: "math",
};

/** Échappe un texte saisi par un utilisateur avant de l'insérer dans du HTML. */
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Échappe une valeur placée entre apostrophes dans un attribut onclick="...('valeur')".
 * escapeHtml ne suffit pas ici : le navigateur décode les entités avant d'exécuter le code.
 */
export function escapeJs(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[^A-Za-z0-9 _.@-]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

/** N'accepte qu'un lien http(s) ou relatif (bloque javascript:, data:, etc.). */
export function safeUrl(url) {
  if (!url) return null;
  try {
    const protocol = new URL(url, window.location.href).protocol;
    return ["http:", "https:", window.location.protocol].includes(protocol) ? String(url) : null;
  } catch (e) {
    return null;
  }
}

export function getStudentPath(subPath = "") {
  const uid = state.activeStudentUid || (state.currentUser && state.currentUser.uid) || "guest_demo";
  const cleanSub = (subPath || "").replace(/^\/+/, "");
  return cleanSub ? `student_data/${uid}/${cleanSub}` : `student_data/${uid}`;
}

export function getMon(d) {
  const dt = new Date(d);
  const day = dt.getDay();
  const diff = dt.getDate() - day + (day === 0 ? -6 : 1);
  return new Date(dt.setDate(diff));
}

export function formatM(m) {
  let h = Math.floor(m / 60),
    min = m % 60;
  return `${h < 10 ? "0" + h : h}:${min < 10 ? "0" + min : min}`;
}

let loadingTimeout = null;

export function showLoading(msg) {
  const textEl = document.getElementById("loadingText");
  const overlayEl = document.getElementById("loadingOverlay");
  if (textEl) textEl.innerText = msg;
  if (overlayEl) overlayEl.style.display = "flex";

  if (loadingTimeout) clearTimeout(loadingTimeout);
  // Auto-timeout de sécurité : ferme automatiquement le chargement après 15 secondes max
  loadingTimeout = setTimeout(() => {
    hideLoading();
  }, 15000);
}

export function hideLoading() {
  if (loadingTimeout) {
    clearTimeout(loadingTimeout);
    loadingTimeout = null;
  }
  const overlayEl = document.getElementById("loadingOverlay");
  if (overlayEl) overlayEl.style.display = "none";
}

export function playBeep() {
  // Tous les sons et bips sont désactivés dans l'application
}

/**
 * Coefficients qui dépendent de la section.
 * Section Mathématiques : SVT coefficient 1 (imprimé sur les sujets officiels inclus dans l'application).
 */
export function getSectionCoef(subjectId) {
  const section = (state.activeStudentProfile || state.currentUserProfile)?.section || "Mathematiques";
  const isMath = section === "Mathematiques";
  if (subjectId === "svt") return isMath ? 1 : 4;
  if (subjectId === "info") return isMath ? 1 : 3;
  return 1;
}

export function getSubjectMeta(sub = "") {
  const s = (sub || "").toLowerCase();
  if (s.includes("math")) return { cls: "ev-math", ico: "📐", name: "Mathématiques", coef: 4 };
  if (s.includes("phys") || s.includes("chim")) return { cls: "ev-phys", ico: "🔬", name: "Sciences Physiques", coef: 4 };
  if (s.includes("svt") || s.includes("scie") || s.includes("3ouloum")) return { cls: "ev-svt", ico: "🧬", name: "Sciences SVT", coef: getSectionCoef("svt") };
  if (s.includes("info") || s.includes("tic") || s.includes("algo")) return { cls: "ev-info", ico: "💻", name: "Informatique", coef: getSectionCoef("info") };
  if (s.includes("philo") || s.includes("falsafa")) return { cls: "ev-philo", ico: "🧠", name: "Philosophie", coef: 1 };
  if (s.includes("arab") || s.includes("3arbi")) return { cls: "ev-arabe", ico: "📖", name: "Arabe", coef: 1 };
  if (s.includes("fran") || s.includes("french")) return { cls: "ev-francais", ico: "🇫🇷", name: "Français", coef: 1 };
  if (s.includes("angl") || s.includes("eng")) return { cls: "ev-anglais", ico: "🇬🇧", name: "Anglais", coef: 1 };
  if (s.includes("sport") || s.includes("eps")) return { cls: "ev-sport", ico: "🏃", name: "Sport", coef: 1 };
  return { cls: "ev-option", ico: "📌", name: sub || "Autre", coef: 1 };
}

export function getEventStatus(eventDay, startMins, endMins, refMonday = state.currentMonday) {
  const now = new Date();
  const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const d = new Date(refMonday);
  d.setDate(d.getDate() + eventDay);
  const sessionDayDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());

  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  // 1. Jour passé (date antérieure à aujourd'hui)
  if (sessionDayDate < todayDate) {
    return { class: "passed", text: '<span class="status-badge badge-passed">✓ PASSÉ</span>' };
  }

  // 2. Même jour qu'aujourd'hui
  if (sessionDayDate.getTime() === todayDate.getTime()) {
    if (currentMinutes >= endMins) {
      return { class: "passed", text: '<span class="status-badge badge-passed">✓ TERMINÉ</span>' };
    }
    if (currentMinutes >= startMins && currentMinutes < endMins) {
      return { class: "in-progress", text: '<span class="status-badge badge-progress">⚡ EN COURS</span>' };
    }
    return { class: "upcoming", text: '<span class="status-badge badge-upcoming">🕒 À VENIR</span>' };
  }

  // 3. Jour futur (date postérieure à aujourd'hui)
  return { class: "upcoming", text: '<span class="status-badge badge-upcoming">🕒 À VENIR</span>' };
}

// Global UI Window Bindings
window.showLoading = showLoading;
window.hideLoading = hideLoading;

window.openOverlay = function (id) {
  const el = document.getElementById(id);
  if (el) el.style.display = "flex";

  if (id === "bacArchiveOverlay") {
    if (window.initBacArchiveTabs) window.initBacArchiveTabs();
  } else if (id === "gradesOverlay") {
    if (window.switchTrimester) window.switchTrimester(state.currentTrimester || "trim1");
  } else if (id === "examsOverlay") {
    if (window.renderExams) window.renderExams();
  } else if (id === "statsOverlay") {
    if (window.renderStatsData) window.renderStatsData();
    if (window.renderGoals) window.renderGoals();
  } else if (id === "timerOverlay") {
    if (window.renderTimer) window.renderTimer();
  } else if (id === "adminOverlay") {
    if (window.loadAdminKPIs) window.loadAdminKPIs();
  }
};

window.closeOverlay = function (id) {
  const el = document.getElementById(id);
  if (el) el.style.display = "none";
};

window.openModal = function (id, day = state.curDayIdx, h = 8) {
  if (state.isReadOnly && (id === "addModal" || id === "addExamModal")) return;
  if (id === "addModal") {
    const mDay = document.getElementById("mDay");
    const mStart = document.getElementById("mStart");
    const mEnd = document.getElementById("mEnd");
    const mFreq = document.getElementById("mFreq");
    const singleDateBox = document.getElementById("singleDateBox");
    const singleDateInput = document.getElementById("mSingleDateInput");
    const mTeacher = document.getElementById("mTeacherName");

    if (mDay) mDay.value = day;
    if (mStart) mStart.value = `${h < 10 ? "0" + h : h}:00`;
    if (mEnd) mEnd.value = `${h + 2 < 10 ? "0" + (h + 2) : h + 2}:00`;
    if (mFreq) {
      mFreq.value = "Chaque semaine";
      mFreq.disabled = false;
    }
    if (mTeacher) mTeacher.value = "";
    if (singleDateBox) singleDateBox.style.display = "none";

    const mRepeatCheck = document.getElementById("mRepeatCheck");
    if (mRepeatCheck) mRepeatCheck.checked = true;

    const mPropFuture = document.getElementById("mPropFuture");
    if (mPropFuture) mPropFuture.checked = true;

    const d = new Date(state.currentMonday);
    d.setDate(d.getDate() + day);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const dateStr = String(d.getDate()).padStart(2, "0");
    if (singleDateInput) singleDateInput.value = `${y}-${m}-${dateStr}`;

    const dateLockLbl = document.getElementById("mStartDateLockLabel");
    if (dateLockLbl) {
      dateLockLbl.innerText = `${state.days[day]} ${d.getDate()} ${state.months[d.getMonth()]} ${y}`;
    }
  }
  const el = document.getElementById(id);
  if (el) el.style.display = "flex";
};

window.closeModal = function (id) {
  const el = document.getElementById(id);
  if (el) el.style.display = "none";
};

let pendingConfirmAction = null;
window.showStyledConfirm = function (title, msg, icon, onConfirm) {
  const titleEl = document.getElementById("customConfirmTitle");
  const msgEl = document.getElementById("customConfirmMsg");
  const icoEl = document.getElementById("customConfirmIcon");
  const okBtn = document.getElementById("customConfirmOkBtn");

  if (titleEl) titleEl.innerText = title || "Confirmation";
  if (msgEl) msgEl.innerText = msg || "Confirmer cette action ?";
  if (icoEl) icoEl.innerText = icon || "⚠️";

  pendingConfirmAction = onConfirm;
  if (okBtn) {
    okBtn.onclick = function () {
      window.closeModal("customConfirmModal");
      if (pendingConfirmAction) pendingConfirmAction();
    };
  }
  window.openModal("customConfirmModal");
};

export function setAppColorTheme(themeName) {
  const validThemes = ["blue", "rose", "purple", "emerald", "orange", "cyan", "gold"];
  const theme = validThemes.includes(themeName) ? themeName : "blue";

  validThemes.forEach((t) => document.body.classList.remove(`theme-${t}`));
  document.body.classList.add(`theme-${theme}`);
  localStorage.setItem("app_color_theme", theme);

  // Mise à jour des cartes actives dans la modale
  validThemes.forEach((t) => {
    const el = document.getElementById(`themeColor_${t}`);
    if (el) el.classList.toggle("active", t === theme);
  });

  if (window.render) window.render();
}

export function setDarkMode(isDark) {
  if (isDark) {
    document.body.classList.add("dark-mode");
  } else {
    document.body.classList.remove("dark-mode");
  }
  localStorage.setItem("app_dark_mode", isDark ? "true" : "false");

  const btn = document.getElementById("btnToggleDark");
  if (btn) {
    btn.innerText = isDark ? "☀️" : "🌙";
    btn.title = isDark ? "Activer le mode clair" : "Activer le mode sombre";
  }
  const sTxt = document.getElementById("sidebarThemeTxt");
  const sIco = document.getElementById("sidebarThemeIco");
  if (sTxt) sTxt.innerText = isDark ? "Mode Clair" : "Mode Sombre";
  if (sIco) sIco.innerText = isDark ? "☀️" : "🌙";

  const darkCard = document.getElementById("themeModeDarkCard");
  const lightCard = document.getElementById("themeModeLightCard");
  if (darkCard) darkCard.classList.toggle("active", isDark);
  if (lightCard) lightCard.classList.toggle("active", !isDark);

  if (window.render) window.render();
}

export function toggleDarkMode() {
  const isDark = !document.body.classList.contains("dark-mode");
  setDarkMode(isDark);
}

export function openThemeModal() {
  const currentTheme = localStorage.getItem("app_color_theme") || "blue";
  const isDark = document.body.classList.contains("dark-mode");

  const validThemes = ["blue", "rose", "purple", "emerald", "orange", "cyan", "gold"];
  validThemes.forEach((t) => {
    const el = document.getElementById(`themeColor_${t}`);
    if (el) el.classList.toggle("active", t === currentTheme);
  });

  const darkCard = document.getElementById("themeModeDarkCard");
  const lightCard = document.getElementById("themeModeLightCard");
  if (darkCard) darkCard.classList.toggle("active", isDark);
  if (lightCard) lightCard.classList.toggle("active", !isDark);

  window.openModal("themeModal");
}

window.setAppColorTheme = setAppColorTheme;
window.setDarkMode = setDarkMode;
window.toggleDarkMode = toggleDarkMode;
window.openThemeModal = openThemeModal;
