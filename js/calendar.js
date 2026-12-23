// js/calendar.js
// Gestion du Planning (Grille PC & Vue Mobile), Détails & Modification de Séance, Examens et Minuteur

import { database, ref, set, get, remove, update } from "./firebase-config.js";
import {
  state,
  getStudentPath,
  getMon,
  formatM,
  getSubjectMeta,
  getEventStatus,
  escapeHtml,
  escapeJs,
  showLoading,
  hideLoading,
} from "./state.js?v=21.6";
import { renderDetailSessionMap, initEditPickerMap } from "./maps.js?v=21.6";

let activeDetailSessionId = null;
let activeDetailSessionDate = null;

export function getSessionDateKey(dayIdx, refMonday = state.currentMonday) {
  const d = new Date(refMonday);
  d.setDate(d.getDate() + dayIdx);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const date = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${date}`;
}

let timerInterval = null;
let timerSeconds = 90 * 60; // 1h 30m par défaut
let timerInitialSeconds = 90 * 60;
let timerRunning = false;

export function setLayout(l) {
  state.layout = l;
  localStorage.setItem("app_layout_final", l);
  render();
}

export function render() {
  const btnMob = document.getElementById("btnMob");
  const btnPc = document.getElementById("btnPc");
  const mobV = document.getElementById("mobView");
  const pcV = document.getElementById("pcView");

  if (state.layout === "mobile") {
    if (btnMob) btnMob.className = "btn-toggle active";
    if (btnPc) btnPc.className = "btn-toggle";
    if (mobV) mobV.style.display = "flex";
    if (pcV) pcV.style.display = "none";
    renderMob();
  } else {
    if (btnPc) btnPc.className = "btn-toggle active";
    if (btnMob) btnMob.className = "btn-toggle";
    if (mobV) mobV.style.display = "none";
    if (pcV) pcV.style.display = "block";
    renderPc();
  }

  const sun = new Date(state.currentMonday);
  sun.setDate(sun.getDate() + 6);
  const lbl = document.getElementById("dateLabel");
  if (lbl) {
    lbl.innerText =
      state.layout === "pc"
        ? `${state.currentMonday.getDate()} ${state.months[state.currentMonday.getMonth()].toUpperCase()} – ${sun.getDate()} ${state.months[sun.getMonth()].toUpperCase()}`
        : `${state.days[state.curDayIdx]} ${new Date(state.currentMonday.getTime() + state.curDayIdx * 86400000).getDate()} ${state.months[new Date(state.currentMonday.getTime() + state.curDayIdx * 86400000).getMonth()]}`;
  }

  renderExams();
  updateHomeStreak();
  updateBacCountdown();
}

export function getWeekNumber(d) {
  const target = new Date(d.valueOf());
  const dayNr = (d.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  const firstThursday = target.valueOf();
  target.setMonth(0, 1);
  if (target.getDay() !== 4) {
    target.setMonth(0, 1 + ((4 - target.getDay() + 7) % 7));
  }
  return 1 + Math.ceil((firstThursday - target) / 604800000);
}

export function shouldShowSession(ev, dayIndex, currentMonday) {
  if (ev.day !== dayIndex) return false;

  const d = new Date(currentMonday);
  d.setDate(d.getDate() + dayIndex);
  const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  // 1. RÈGLE STRICTE DE NON-RÉTROACTIVITÉ (START DATE LOCK)
  // Ne JAMAIS afficher de séance pour les dates antérieures à sa date de début startDate !
  if (ev.startDate && dateKey < ev.startDate) {
    return false;
  }

  // 2. Cas "Ce jour seulement" (Séance unique)
  if (ev.freq && ev.freq.includes("Ce jour seulement")) {
    if (ev.singleDate && ev.singleDate !== dateKey) {
      return false;
    }
    if (!ev.singleDate && ev.startDate && ev.startDate !== dateKey) {
      return false;
    }
  }

  // 3. Cas Fin de récurrence (Cette séance et toutes les suivantes)
  // Toutes les séances passées (dateKey < ev.untilDate) restent visibles !
  if (ev.untilDate && dateKey >= ev.untilDate) {
    return false;
  }

  // 4. Cas Séance annulée / exclue pour cette date précise (Cette séance uniquement)
  if (ev.excludedDates) {
    if (Array.isArray(ev.excludedDates) && ev.excludedDates.includes(dateKey)) {
      return false;
    }
    if (typeof ev.excludedDates === "object" && ev.excludedDates[dateKey]) {
      return false;
    }
  }

  // 5. Cas "Par quinzaine" (1 semaine sur 2)
  if (ev.freq && ev.freq.includes("quinzaine")) {
    const weekNum = getWeekNumber(d);
    const baseParity = ev.baseWeekParity ?? 0;
    if (weekNum % 2 !== baseParity) {
      return false;
    }
  }

  return true;
}

export function updateAddModalDateLock() {
  const day = parseInt(document.getElementById("mDay")?.value || "0");
  const baseMonday = state.currentMonday ? new Date(state.currentMonday) : getMon(new Date());
  const d = new Date(baseMonday);
  d.setDate(d.getDate() + day);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dt = String(d.getDate()).padStart(2, "0");
  const dateStr = `${y}-${m}-${dt}`;

  const lbl = document.getElementById("mStartDateLockLabel");
  if (lbl) {
    lbl.innerText = `${state.days[day]} ${d.getDate()} ${state.months[d.getMonth()]} ${y}`;
  }
  const singleDateInp = document.getElementById("mSingleDateInput");
  if (singleDateInp) {
    singleDateInp.value = dateStr;
  }
}

export function onRepeatToggle(checked) {
  const freqSel = document.getElementById("mFreq");
  const singleBox = document.getElementById("singleDateBox");
  const radFuture = document.getElementById("mPropFuture");
  const radThisOnly = document.getElementById("mPropThisOnly");

  if (checked) {
    if (radFuture) radFuture.checked = true;
    if (freqSel) freqSel.disabled = false;
    if (singleBox) singleBox.style.display = "none";
  } else {
    if (radThisOnly) radThisOnly.checked = true;
    if (freqSel) freqSel.disabled = true;
  }
}

export function onPropagationChange(mode) {
  const repeatCheck = document.getElementById("mRepeatCheck");
  const singleBox = document.getElementById("singleDateBox");
  const freqSel = document.getElementById("mFreq");

  if (mode === "this_week_only") {
    if (repeatCheck) repeatCheck.checked = false;
    if (freqSel) freqSel.disabled = true;
    if (singleBox) singleBox.style.display = "none";
  } else {
    if (repeatCheck) repeatCheck.checked = true;
    if (freqSel) freqSel.disabled = false;
    if (singleBox) singleBox.style.display = "none";
  }
}

export function onFreqChange(val) {
  const singleDateBox = document.getElementById("singleDateBox");
  if (singleDateBox) {
    singleDateBox.style.display = val && val.includes("Ce jour seulement") ? "block" : "none";
  }
}

export function onEditFreqChange(val) {
  const editSingleDateBox = document.getElementById("sdEditSingleDateBox");
  if (editSingleDateBox) {
    editSingleDateBox.style.display = val && val.includes("Ce jour seulement") ? "block" : "none";
  }
}

export function renderPc() {
  const pHead = document.getElementById("pcHeader");
  if (!pHead) return;
  pHead.innerHTML = '<div style="background:var(--dash);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;color:var(--muted);">H</div>';

  const now = new Date();
  const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  for (let i = 0; i < 7; i++) {
    const d = new Date(state.currentMonday);
    d.setDate(d.getDate() + i);
    const dayDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const isToday = dayDate.getTime() === todayDate.getTime();
    const isPast = dayDate < todayDate;

    let headerBg = isToday ? "var(--primary)" : "var(--dash)";
    let headerColor = isToday ? "#fff" : (isPast ? "var(--muted)" : "var(--text)");
    let headerOpacity = isPast ? "opacity: 0.7;" : "";

    pHead.innerHTML += `<div style="background:${headerBg};color:${headerColor};${headerOpacity}border-radius:10px;padding:6px;text-align:center;font-weight:700;font-size:12px;cursor:pointer;transition:all 0.2s ease;" onclick="window.selectDay(${i})">${state.days[i]}${isToday ? ' <span style="font-size:9px;background:rgba(255,255,255,0.25);padding:1px 4px;border-radius:99px;font-weight:900;">Auj.</span>' : ''}<br><span style="font-size:10px;opacity:0.85;">${d.getDate()} ${state.months[d.getMonth()]}</span></div>`;
  }

  const tCol = document.getElementById("timeCol");
  if (!tCol) return;
  tCol.innerHTML = "";
  for (let h = 8; h <= 24; h++) tCol.innerHTML += `<div class="h-slot">${h === 24 ? "00" : h < 10 ? "0" + h : h}:00</div>`;

  const dCol = document.getElementById("daysCol");
  if (!dCol) return;
  dCol.innerHTML = "";
  for (let day = 0; day < 7; day++) {
    const d = new Date(state.currentMonday);
    d.setDate(d.getDate() + day);
    const dayDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const isPastDay = dayDate < todayDate;

    const col = document.createElement("div");
    col.className = `col-day ${isPastDay ? "col-passed" : ""}`;
    for (let h = 8; h <= 24; h++) {
      const clickAttr = state.isReadOnly ? "" : `onclick="window.openModal('addModal', ${day}, ${h === 24 ? 23 : h})"`;
      col.innerHTML += `<div class="h-slot" ${clickAttr}></div>`;
    }

    const dateKey = getSessionDateKey(day);
    state.db
      .filter((e) => shouldShowSession(e, day, state.currentMonday))
      .forEach((ev) => {
        const meta = getSubjectMeta(ev.sub);
        const status = getEventStatus(ev.day, ev.s, ev.e, state.currentMonday);
        const top = ((ev.s - 480) / 60) * 46;
        const hPx = Math.max(30, ((ev.e - ev.s) / 60) * 46);

        const isQuin = ev.freq && ev.freq.includes("quinzaine");
        const isSingle = ev.freq && ev.freq.includes("Ce jour seulement");
        const isHome = ev.type && ev.type.includes("maison");
        const isOnline = ev.type && ev.type.includes("ligne");
        const isPart = ev.type && (ev.type.includes("Particulier") || ev.type.toLowerCase().includes("etude") || ev.type.toLowerCase().includes("étude"));
        const isLycee = !isPart && !isHome && !isOnline;

        let typeClass = "type-card-lycee";
        let typePill = '<span class="type-pill pill-lycee">🏫 LYCÉE</span>';
        if (isPart) {
          typeClass = "type-card-etude";
          typePill = '<span class="type-pill pill-etude">⭐ ÉTUDE</span>';
        } else if (isHome) {
          typeClass = "type-card-maison";
          typePill = '<span class="type-pill pill-maison">🏠 MAISON</span>';
        } else if (isOnline) {
          typeClass = "type-card-enligne";
          typePill = '<span class="type-pill pill-enligne">💻 LIGNE</span>';
        }

        const todoKey = `${ev.id}_${dateKey}`;
        const todoObj = state.sessionDateTodos && state.sessionDateTodos[todoKey];
        const hasTodo = Boolean(todoObj && todoObj.todo && todoObj.todo.trim());
        const isDone = todoObj && todoObj.todoDone === true;

        const c = document.createElement("div");
        c.className = `event-card ${typeClass} ${meta.cls} ${status.class}`;
        c.style.top = `${top}px`;
        c.style.height = `${hPx}px`;
        c.innerHTML = `
          <div>
            <div style="display:flex; justify-content:space-between; align-items:center; gap:2px; margin-bottom:1px;">
              ${typePill}
              ${status.text}
            </div>
            <div style="font-weight:800; font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
              ${meta.ico} ${escapeHtml(ev.sub)}
            </div>
            ${isPart && ev.teacher ? `<div style="font-size:9.5px; font-weight:700; color:#7c3aed; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">👨‍🏫 ${escapeHtml(ev.teacher)}</div>` : ""}
            <div style="margin-top:1px; display:flex; gap:2px; flex-wrap:wrap;">
              ${isPart ? `<span class="tag-meta tag-particular-loc" onclick="event.stopPropagation(); window.openMapViewer('${escapeJs(ev.id)}')" title="Cours particulier ${ev.teacher ? `avec ${escapeHtml(ev.teacher)}` : ''} - Voir sur la carte">📍 ${escapeHtml(ev.location?.address ? (ev.location.address.length > 12 ? ev.location.address.substring(0, 12) + "..." : ev.location.address) : "Particulier")}</span>` : ""}
              ${isQuin ? `<span class="tag-meta" style="background:#f59e0b; color:white;">⏳ 1/2</span>` : ""}
              ${isSingle ? `<span class="tag-meta" style="background:#ec4899; color:white;">📍 Unique</span>` : ""}
              ${hasTodo ? `<span class="tag-meta" style="${isDone ? "background:#059669; color:white; font-weight:800;" : "background:#ea580c; color:white; font-weight:800;"}" onclick="event.stopPropagation(); window.toggleSessionTodoDone('${escapeJs(ev.id)}', '${dateKey}', event)" title="Exercices pour le ${dateKey} : ${escapeHtml(todoObj.todo)} (Cliquer pour basculer Fait/Non fait)">${isDone ? "✅ Ex. Fait" : "⏳ Ex. À faire"}</span>` : ""}
            </div>
          </div>
          <div style="font-size:9px; opacity:0.85; font-weight:700;">${formatM(ev.s)} - ${formatM(ev.e)}</div>
        `;

        c.style.cursor = "pointer";
        c.onclick = (e) => {
          e.stopPropagation();
          window.openSessionDetails(ev.id, dateKey);
        };
        col.appendChild(c);
      });
    dCol.appendChild(col);
  }
}

export function renderMob() {
  const sc = document.getElementById("mobScroller");
  if (!sc) return;
  sc.innerHTML = "";

  const now = new Date();
  const todayDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  for (let i = 0; i < 7; i++) {
    const d = new Date(state.currentMonday);
    d.setDate(d.getDate() + i);
    const dayDate = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    const isToday = dayDate.getTime() === todayDate.getTime();
    const isPast = dayDate < todayDate;

    sc.innerHTML += `
      <div class="mob-chip ${i === state.curDayIdx ? "active" : ""} ${isPast ? "chip-past" : ""}" onclick="window.selectDay(${i})">
        <div style="font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;gap:3px;">
          ${state.days[i].substring(0, 3)} ${isToday ? '<span style="font-size:8px;">🔵</span>' : ""}
        </div>
        <div style="font-size:10px;opacity:${isPast ? '0.7' : '0.9'};">${d.getDate()} ${state.months[d.getMonth()]}</div>
      </div>
    `;
  }
  const ml = document.getElementById("mobList");
  if (!ml) return;
  ml.innerHTML = "";
  const dayEvs = state.db.filter((e) => shouldShowSession(e, state.curDayIdx, state.currentMonday)).sort((a, b) => a.s - b.s);
  if (!dayEvs.length) {
    ml.innerHTML = '<div style="text-align:center;padding:40px;color:var(--muted);font-size:13px;">☕ Aucune séance prévue ce jour-là.</div>';
    return;
  }
  const curDateKey = getSessionDateKey(state.curDayIdx);
  dayEvs.forEach((ev) => {
    const meta = getSubjectMeta(ev.sub);
    const status = getEventStatus(ev.day, ev.s, ev.e, state.currentMonday);
    const isQuin = ev.freq && ev.freq.includes("quinzaine");
    const isSingle = ev.freq && ev.freq.includes("Ce jour seulement");
    const isHome = ev.type && ev.type.includes("maison");
    const isOnline = ev.type && ev.type.includes("ligne");
    const isPart = ev.type && (ev.type.includes("Particulier") || ev.type.toLowerCase().includes("etude") || ev.type.toLowerCase().includes("étude"));
    const isLycee = !isPart && !isHome && !isOnline;

    let typeClass = "type-card-lycee";
    let typePill = '<span class="type-pill pill-lycee">🏫 LYCÉE</span>';
    if (isPart) {
      typeClass = "type-card-etude";
      typePill = '<span class="type-pill pill-etude">⭐ ÉTUDE / COURS PRIVÉ</span>';
    } else if (isHome) {
      typeClass = "type-card-maison";
      typePill = '<span class="type-pill pill-maison">🏠 MAISON / AUTONOMIE</span>';
    } else if (isOnline) {
      typeClass = "type-card-enligne";
      typePill = '<span class="type-pill pill-enligne">💻 EN LIGNE</span>';
    }

    const todoKey = `${ev.id}_${curDateKey}`;
    const todoObj = state.sessionDateTodos && state.sessionDateTodos[todoKey];
    const hasTodo = Boolean(todoObj && todoObj.todo && todoObj.todo.trim());
    const isDone = todoObj && todoObj.todoDone === true;

    ml.innerHTML += `
      <div class="mob-card ${typeClass} ${meta.cls} ${status.class}" style="cursor: pointer;" onclick="window.openSessionDetails('${escapeJs(ev.id)}', '${curDateKey}')">
        <div>
          <div style="display:flex; justify-content:space-between; align-items:center; gap:4px; margin-bottom:3px;">
            ${typePill}
            ${status.text}
          </div>
          <div style="font-size:15px;font-weight:800;">${meta.ico} ${escapeHtml(ev.sub)}</div>
          ${isPart && ev.teacher ? `<div style="font-size:12px; font-weight:700; color:#7c3aed; margin-top:1px;">👨‍🏫 Professeur : ${escapeHtml(ev.teacher)}</div>` : ""}
          <div style="margin:4px 0; display:flex; gap:3px; flex-wrap:wrap;">
            ${isPart ? `<span class="tag-meta tag-particular-loc" style="background:#7c3aed; color:white; font-weight:800;">📍 ${escapeHtml(ev.location?.address || "Cours Particulier")}</span>` : ""}
            ${isQuin ? `<span class="tag-meta" style="background:#f59e0b; color:white;">⏳ 1/2 quinzaine</span>` : ""}
            ${isSingle ? `<span class="tag-meta" style="background:#ec4899; color:white;">📍 Unique</span>` : ""}
            ${hasTodo ? `<span class="tag-meta" style="${isDone ? "background:#059669; color:white; font-weight:800;" : "background:#ea580c; color:white; font-weight:800;"}" onclick="event.stopPropagation(); window.toggleSessionTodoDone('${escapeJs(ev.id)}', '${curDateKey}', event)" title="Cliquer pour basculer Fait/Non fait">${isDone ? "✅ Exercices Faits" : "⏳ Exercices À faire"}</span>` : ""}
          </div>
          <div style="font-size:12px;opacity:0.85;font-weight:600;">🕒 ${formatM(ev.s)} - ${formatM(ev.e)}</div>
        </div>
        <button onclick="event.stopPropagation(); window.openSessionDetails('${escapeJs(ev.id)}', '${curDateKey}')" style="border:none;background:none;font-size:18px;cursor:pointer;" title="Détails & Modification">ℹ️</button>
      </div>
    `;
  });
}

export function shift(d) {
  if (state.layout === "pc") {
    state.currentMonday = new Date(state.currentMonday.getTime() + d * 7 * 86400000);
  } else {
    let newDay = state.curDayIdx + d;
    if (newDay > 6) {
      state.currentMonday = new Date(state.currentMonday.getTime() + 7 * 86400000);
      state.curDayIdx = 0;
    } else if (newDay < 0) {
      state.currentMonday = new Date(state.currentMonday.getTime() - 7 * 86400000);
      state.curDayIdx = 6;
    } else {
      state.curDayIdx = newDay;
    }
  }
  render();
}

/** Choix d'un jour (en-tête de la semaine ou pastilles du téléphone). */
export function selectDay(index) {
  state.curDayIdx = index;
  render();
}

export function goToToday() {
  const n = new Date();
  state.currentMonday = getMon(n);
  state.curDayIdx = (n.getDay() + 6) % 7;
  render();
}

export function clearAllData() {
  if (state.isReadOnly) return;
  window.showStyledConfirm(
    "Vider tout le planning",
    "Attention : Toutes vos séances enregistrées seront définitivement supprimées.",
    "⚠️",
    () => {
      set(ref(database, getStudentPath("seances")), null);
    }
  );
}

export function clearLyceeData() {
  if (state.isReadOnly) return alert("Accès en lecture seule.");
  const lyceeSessions = (state.db || []).filter((e) => {
    const t = (e.type || "").toLowerCase();
    return t.includes("lyc") || t === "lycée" || t === "lycee";
  });

  if (!lyceeSessions.length) {
    alert("ℹ️ Aucun cours de lycée n'a été trouvé dans votre emploi du temps.");
    return;
  }

  window.showStyledConfirm(
    "Supprimer les cours de lycée",
    `Voulez-vous supprimer les ${lyceeSessions.length} séance(s) de lycée pour votre changement d'emploi du temps ?\n\n(Vos cours particuliers, études et devoirs personnels seront soigneusement conservés)`,
    "🏫",
    async () => {
      showLoading("Suppression des cours de lycée...");
      try {
        const promises = lyceeSessions.map((ev) =>
          remove(ref(database, getStudentPath("seances/" + ev.id)))
        );
        await Promise.all(promises);
        state.db = (state.db || []).filter((e) => !lyceeSessions.some((l) => l.id === e.id));
        render();
        hideLoading();
        alert(`✅ ${lyceeSessions.length} cours de lycée ont été supprimés avec succès !\nVous pouvez maintenant scanner ou saisir votre nouvel emploi du temps.`);
      } catch (err) {
        hideLoading();
        alert("Erreur lors de la suppression : " + err.message);
      }
    }
  );
}

export function saveEvent() {
  if (state.isReadOnly) return alert("Accès en lecture seule.");
  const sub = document.getElementById("mSub")?.value.trim();
  if (!sub) return alert("Veuillez sélectionner une matière.");
  const type = document.getElementById("mType")?.value;
  const day = parseInt(document.getElementById("mDay")?.value || "0");
  const [sH, sM] = (document.getElementById("mStart")?.value || "08:00").split(":").map(Number);
  const [eH, eM] = (document.getElementById("mEnd")?.value || "10:00").split(":").map(Number);

  // RÈGLE STRICTE DE NON-RÉTROACTIVITÉ (START DATE LOCK)
  // Détermine la date de départ précise (startDate) correspondant à la semaine affichée à l'écran
  const baseMonday = state.currentMonday ? new Date(state.currentMonday) : getMon(new Date());
  const targetDate = new Date(baseMonday);
  targetDate.setDate(targetDate.getDate() + day);
  const baseWeekParity = getWeekNumber(targetDate) % 2;
  const targetDateStr = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, "0")}-${String(targetDate.getDate()).padStart(2, "0")}`;

  const isRepeatChecked = document.getElementById("mRepeatCheck") ? document.getElementById("mRepeatCheck").checked : true;
  const propagationMode = document.querySelector('input[name="mPropagation"]:checked')?.value || (isRepeatChecked ? "future" : "this_week_only");

  let freq = "Chaque semaine";
  let singleDate = null;
  const startDate = targetDateStr; // Verrouillage absolu sur la date active du calendrier (t >= startDate)

  if (!isRepeatChecked || propagationMode === "this_week_only") {
    freq = "Ce jour seulement";
    singleDate = document.getElementById("mSingleDateInput")?.value || targetDateStr;
  } else {
    const rawFreq = document.getElementById("mFreq")?.value;
    if (rawFreq && rawFreq.includes("quinzaine")) {
      freq = "Par quinzaine (1 semaine sur 2)";
    } else {
      freq = "Chaque semaine";
    }
  }

  const newId = Date.now().toString();

  let locData = null;
  let teacher = null;
  if (type === "Particulier") {
    teacher = document.getElementById("mTeacherName")?.value.trim() || null;
    const addr = document.getElementById("mLocationText")?.value.trim() || "Cours Particulier";
    const lat = parseFloat(document.getElementById("mLocationLat")?.value) || 36.8065;
    const lng = parseFloat(document.getElementById("mLocationLng")?.value) || 10.1815;
    locData = { address: addr, lat, lng };
  }

  const newEvent = {
    id: newId,
    day,
    s: sH * 60 + sM,
    e: eH * 60 + eM,
    sub,
    type,
    freq,
    baseWeekParity,
    singleDate,
    startDate, // INTERDICTION STRICTE D'ÉCRIRE OU AFFICHER DES SÉANCES DANS LE PASSÉ
    location: locData,
    teacher: teacher || null,
  };

  set(ref(database, getStudentPath("seances/" + newId)), newEvent);
  const mTeacherInp = document.getElementById("mTeacherName");
  if (mTeacherInp) mTeacherInp.value = "";
  window.closeModal("addModal");
}

export function deleteEvent(id, explicitDateKey = null) {
  if (state.isReadOnly) return;
  const ev = state.db.find((e) => e.id === id);
  if (!ev) return;
  activeDetailSessionId = id;
  activeDetailSessionDate = explicitDateKey || getSessionDateKey(ev.day);
  handleDeleteActiveSession();
}

export function openSessionDetails(id, explicitDateKey = null) {
  const ev = state.db.find((e) => e.id === id);
  if (!ev) return;
  activeDetailSessionId = id;

  const dateKey = explicitDateKey || getSessionDateKey(ev.day);
  activeDetailSessionDate = dateKey;

  const meta = getSubjectMeta(ev.sub);
  const durMin = ev.e - ev.s;
  const durHours = (durMin / 60).toFixed(1).replace(".0", "");

  const icoEl = document.getElementById("sdIco");
  const subEl = document.getElementById("sdSubTitle");
  const timeEl = document.getElementById("sdTimeBadge");
  const typeEl = document.getElementById("sdTypeVal");
  const freqEl = document.getElementById("sdFreqVal");
  const todoInp = document.getElementById("sdTodoText");
  const todoDoneInp = document.getElementById("sdTodoDone");

  let formattedDateHeader = `🗓️ ${state.days[ev.day]}`;
  if (dateKey) {
    const parts = dateKey.split("-").map(Number);
    if (parts.length === 3) {
      const dObj = new Date(parts[0], parts[1] - 1, parts[2]);
      formattedDateHeader = `🗓️ ${state.days[ev.day]} ${dObj.getDate()} ${state.months[dObj.getMonth()]}`;
    }
  }

  if (icoEl) icoEl.innerText = meta.ico;
  if (subEl) subEl.innerText = `${ev.sub} (Coef ${meta.coef || 1})`;
  if (timeEl) timeEl.innerText = `${formattedDateHeader} • ${formatM(ev.s)} - ${formatM(ev.e)} (${durHours}h)`;
  if (typeEl) typeEl.innerText = ev.type || "À la maison";
  if (freqEl) {
    if (ev.freq && ev.freq.includes("Ce jour seulement")) {
      freqEl.innerText = `📍 Ce jour seulement (${ev.singleDate || dateKey})`;
    } else if (ev.freq && ev.freq.includes("quinzaine")) {
      freqEl.innerText = "⏳ 1 semaine sur 2 (Quinzaine)";
    } else {
      freqEl.innerText = "🔁 Chaque semaine";
    }
  }

  // Récupération des devoirs/exercices isolés pour CETTE date précise
  const todoKey = `${id}_${dateKey}`;
  const dateTodo = (state.sessionDateTodos && state.sessionDateTodos[todoKey]) || {};

  if (todoInp) {
    todoInp.value = dateTodo.todo || "";
    todoInp.readOnly = state.isReadOnly;
    todoInp.placeholder = state.isReadOnly
      ? "Aucun exercice spécifié pour cette séance."
      : "Ex: Exercices 1, 2 et 4 p.85 (Série Continuité et Limites) / Apprendre le cours...";
  }
  if (todoDoneInp) todoDoneInp.checked = dateTodo.todoDone === true;
  updateSdTodoStatusButton(dateTodo.todoDone === true);

  const todoStatusBtn = document.getElementById("sdTodoStatusToggleBtn");
  if (todoStatusBtn) {
    todoStatusBtn.style.pointerEvents = state.isReadOnly ? "none" : "auto";
    todoStatusBtn.title = state.isReadOnly ? "Consultation parent (Lecture seule)" : "Cliquer pour basculer le statut";
  }

  const editTabBtn = document.getElementById("sdTabEditBtn");
  if (editTabBtn) {
    editTabBtn.style.display = state.isReadOnly ? "none" : "block";
  }

  const overviewActionSec = document.getElementById("sdOverviewActionSec");
  if (overviewActionSec) {
    overviewActionSec.style.display = state.isReadOnly ? "none" : "flex";
  }

  const isPart = ev.type && ev.type.includes("Particulier");
  const mapSec = document.getElementById("sdParticularMapSection");
  const locAddrEl = document.getElementById("sdLocationAddressText");
  const gNavBtn = document.getElementById("sdBtnGoogleNav");
  const copyAddrBtn = document.getElementById("sdBtnCopyAddr");

  if (isPart || ev.location) {
    const loc = ev.location || { address: "Cours Particulier", lat: 36.8065, lng: 10.1815 };
    if (mapSec) mapSec.style.display = "flex";
    if (locAddrEl) locAddrEl.innerText = loc.address || "Cours Particulier";

    if (gNavBtn) {
      gNavBtn.onclick = function () {
        window.open(`https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}`, "_blank");
      };
    }
    if (copyAddrBtn) {
      copyAddrBtn.onclick = function () {
        navigator.clipboard.writeText(loc.address || "Cours Particulier");
        alert("📋 Adresse copiée : " + (loc.address || "Cours Particulier"));
      };
    }
    renderDetailSessionMap(loc, meta, ev.sub);
  } else {
    if (mapSec) mapSec.style.display = "none";
  }

  // Affichage du nom du professeur dans la vue d'ensemble (si cours particulier)
  const teacherBox = document.getElementById("sdParticularTeacherBox");
  const teacherVal = document.getElementById("sdParticularTeacherVal");
  if (teacherBox) {
    if (isPart && ev.teacher) {
      teacherBox.style.display = "flex";
      if (teacherVal) teacherVal.innerText = ev.teacher;
    } else {
      teacherBox.style.display = "none";
    }
  }

  const editId = document.getElementById("sdEditId");
  const editSub = document.getElementById("sdEditSub");
  const editType = document.getElementById("sdEditType");
  const editTeacher = document.getElementById("sdEditTeacher");
  const editFreq = document.getElementById("sdEditFreq");
  const editSingleDateBox = document.getElementById("sdEditSingleDateBox");
  const editSingleDateInput = document.getElementById("sdEditSingleDateInput");
  const editDay = document.getElementById("sdEditDay");
  const editStart = document.getElementById("sdEditStart");
  const editEnd = document.getElementById("sdEditEnd");
  const editLocText = document.getElementById("sdEditLocText");
  const editLocLat = document.getElementById("sdEditLocLat");
  const editLocLng = document.getElementById("sdEditLocLng");

  if (editId) editId.value = ev.id;
  if (editSub) editSub.value = ev.sub;
  if (editType) editType.value = ev.type || "À la maison";
  if (editTeacher) editTeacher.value = ev.teacher || "";
  if (editFreq) {
    editFreq.value = ev.freq || "Chaque semaine";
    if (editSingleDateBox) {
      editSingleDateBox.style.display = ev.freq && ev.freq.includes("Ce jour seulement") ? "block" : "none";
    }
  }
  if (editSingleDateInput) {
    editSingleDateInput.value = ev.singleDate || dateKey;
  }
  if (editDay) editDay.value = ev.day;
  if (editStart) editStart.value = formatM(ev.s);
  if (editEnd) editEnd.value = formatM(ev.e);

  const locObj = ev.location || { address: "", lat: 36.8065, lng: 10.1815 };
  if (editLocText) editLocText.value = locObj.address || "";
  if (editLocLat) editLocLat.value = locObj.lat || 36.8065;
  if (editLocLng) editLocLng.value = locObj.lng || 10.1815;

  switchSdTab("overview");
  window.openModal("sessionDetailModal");
}

export function switchSdTab(tab) {
  const tabOverviewBtn = document.getElementById("sdTabOverviewBtn");
  const tabEditBtn = document.getElementById("sdTabEditBtn");
  const viewOverview = document.getElementById("sdViewOverview");
  const viewEdit = document.getElementById("sdViewEdit");

  if (tabOverviewBtn) tabOverviewBtn.classList.toggle("active", tab === "overview");
  if (tabEditBtn) tabEditBtn.classList.toggle("active", tab === "edit");
  if (viewOverview) viewOverview.style.display = tab === "overview" ? "flex" : "none";
  if (viewEdit) viewEdit.style.display = tab === "edit" ? "flex" : "none";

  if (tab === "edit") {
    const type = document.getElementById("sdEditType")?.value || "À la maison";
    onEditSessionTypeChange(type);
  }
}

export function onEditSessionTypeChange(val) {
  const mapBox = document.getElementById("sdEditMapBox");
  if (val === "Particulier") {
    if (mapBox) mapBox.style.display = "flex";
    const lat = parseFloat(document.getElementById("sdEditLocLat")?.value) || 36.8065;
    const lng = parseFloat(document.getElementById("sdEditLocLng")?.value) || 10.1815;
    setTimeout(() => {
      initEditPickerMap(lat, lng);
    }, 150);
  } else {
    if (mapBox) mapBox.style.display = "none";
  }
}

export function updateSdTodoStatusButton(isDone) {
  const btn = document.getElementById("sdTodoStatusToggleBtn");
  if (!btn) return;
  if (isDone) {
    btn.innerText = "✅ Devoirs Faits";
    btn.style.background = "#dcfce7";
    btn.style.color = "#15803d";
    btn.style.borderColor = "#86efac";
  } else {
    btn.innerText = "⏳ À faire";
    btn.style.background = "#ffedd5";
    btn.style.color = "#c2410c";
    btn.style.borderColor = "#fdba74";
  }
}

export async function saveQuickSessionTodo(explicitDoneStatus = null) {
  if (state.isReadOnly || !activeDetailSessionId || !activeDetailSessionDate) return;
  const textEl = document.getElementById("sdTodoText");
  const todo = textEl ? textEl.value.trim() : "";
  const checkbox = document.getElementById("sdTodoDone");
  let todoDone = checkbox ? checkbox.checked : false;
  if (explicitDoneStatus !== null) {
    todoDone = explicitDoneStatus;
    if (checkbox) checkbox.checked = todoDone;
  }

  updateSdTodoStatusButton(todoDone);

  const key = `${activeDetailSessionId}_${activeDetailSessionDate}`;
  if (!state.sessionDateTodos) state.sessionDateTodos = {};

  if (!todo && !todoDone) {
    delete state.sessionDateTodos[key];
    await remove(ref(database, getStudentPath(`seances_todos/${key}`)));
  } else {
    const todoObj = {
      todo,
      todoDone,
      date: activeDetailSessionDate,
      sessionId: activeDetailSessionId,
    };
    state.sessionDateTodos[key] = todoObj;
    await set(ref(database, getStudentPath(`seances_todos/${key}`)), todoObj);
  }

  render();
}

export function toggleSdTodoStatus() {
  const checkbox = document.getElementById("sdTodoDone");
  const current = checkbox ? checkbox.checked : false;
  saveQuickSessionTodo(!current);
}

export function askTutorAboutSessionTodo() {
  const todo = document.getElementById("sdTodoText")?.value.trim();
  const sub = document.getElementById("sdSubTitle")?.innerText || "";
  window.closeModal("sessionDetailModal");
  window.openTutorChat();
  const prompt = todo
    ? `Bonjour ! Dans mon cours de ${sub}, j'ai ces exercices à faire :\n"${todo}"\nPeux-tu m'expliquer la méthode et me donner des conseils pour les résoudre ?`
    : `Bonjour ! Peux-tu me donner des exercices d'entraînement types Bac pour mon cours de ${sub} ?`;
  window.useTutorQuickPrompt(prompt);
}

export async function toggleSessionTodoDone(sessionId, dateKey, e) {
  if (e) e.stopPropagation();
  if (state.isReadOnly) return;
  const key = `${sessionId}_${dateKey}`;
  const currentObj = (state.sessionDateTodos && state.sessionDateTodos[key]) || {};
  const newDone = !currentObj.todoDone;
  if (!state.sessionDateTodos) state.sessionDateTodos = {};
  state.sessionDateTodos[key] = {
    ...currentObj,
    todoDone: newDone,
    date: dateKey,
    sessionId: sessionId,
  };
  await update(ref(database, getStudentPath(`seances_todos/${key}`)), {
    todoDone: newDone,
    date: dateKey,
    sessionId: sessionId,
  });
  render();
}

export async function handleSaveEditedSession(e) {
  e.preventDefault();
  if (state.isReadOnly || !activeDetailSessionId) return alert("Accès en lecture seule.");

  const sub = document.getElementById("sdEditSub")?.value.trim();
  const type = document.getElementById("sdEditType")?.value;
  const freq = document.getElementById("sdEditFreq")?.value;
  const day = parseInt(document.getElementById("sdEditDay")?.value || "0");
  const [sH, sM] = (document.getElementById("sdEditStart")?.value || "08:00").split(":").map(Number);
  const [eH, eM] = (document.getElementById("sdEditEnd")?.value || "10:00").split(":").map(Number);

  let locData = null;
  let teacher = null;
  if (type === "Particulier") {
    teacher = document.getElementById("sdEditTeacher")?.value.trim() || null;
    const addr = document.getElementById("sdEditLocText")?.value.trim() || "Cours Particulier";
    const lat = parseFloat(document.getElementById("sdEditLocLat")?.value) || 36.8065;
    const lng = parseFloat(document.getElementById("sdEditLocLng")?.value) || 10.1815;
    locData = { address: addr, lat, lng };
  }

  showLoading("Enregistrement des modifications...");
  try {
    await update(ref(database, getStudentPath("seances/" + activeDetailSessionId)), {
      sub,
      type,
      freq,
      day,
      s: sH * 60 + sM,
      e: eH * 60 + eM,
      location: locData,
      teacher: teacher || null,
    });
    hideLoading();
    window.closeModal("sessionDetailModal");
    alert("✨ Séance modifiée avec succès !");
  } catch (err) {
    hideLoading();
    alert("Erreur lors de la modification : " + err.message);
  }
}

export function handleDeleteActiveSession() {
  if (state.isReadOnly || !activeDetailSessionId) return;
  const ev = state.db.find((e) => e.id === activeDetailSessionId);
  if (!ev) return;

  const dateKey = activeDetailSessionDate || getSessionDateKey(ev.day);
  const isSingle = Boolean(ev.freq && ev.freq.includes("Ce jour seulement"));

  let formattedDateStr = state.days[ev.day];
  let formattedDateShort = dateKey;
  if (dateKey) {
    const parts = dateKey.split("-").map(Number);
    if (parts.length === 3) {
      const dObj = new Date(parts[0], parts[1] - 1, parts[2]);
      formattedDateStr = `${state.days[ev.day]} ${dObj.getDate()} ${state.months[dObj.getMonth()]} ${dObj.getFullYear()}`;
      formattedDateShort = `${String(dObj.getDate()).padStart(2, "0")}/${String(dObj.getMonth() + 1).padStart(2, "0")}/${dObj.getFullYear()}`;
    }
  }

  const meta = getSubjectMeta(ev.sub);

  if (isSingle) {
    // Séance unique ponctuelle
    window.showStyledConfirm(
      "Supprimer la séance unique",
      `Voulez-vous vraiment supprimer cette séance unique de ${ev.sub} du ${formattedDateStr} (${formatM(ev.s)} - ${formatM(ev.e)}) ?`,
      "🗑️",
      async () => {
        showLoading("Suppression...");
        try {
          await remove(ref(database, getStudentPath("seances/" + activeDetailSessionId)));
          const todoKey = `${activeDetailSessionId}_${dateKey}`;
          await remove(ref(database, getStudentPath(`seances_todos/${todoKey}`)));
          if (state.sessionDateTodos && state.sessionDateTodos[todoKey]) {
            delete state.sessionDateTodos[todoKey];
          }
          state.db = state.db.filter((e) => e.id !== activeDetailSessionId);
          hideLoading();
          window.closeModal("sessionDetailModal");
          render();
        } catch (err) {
          hideLoading();
          alert("Erreur lors de la suppression : " + err.message);
        }
      }
    );
    return;
  }

  // Séance récurrente hebdomadaire ou quinzaine
  const delRecurSub = document.getElementById("delRecurSub");
  const delRecurIco = document.getElementById("delRecurIco");
  const delRecurDateInfo = document.getElementById("delRecurDateInfo");
  const delRecurFreqSubtitle = document.getElementById("delRecurFreqSubtitle");
  const delRecurDateThisOnly = document.getElementById("delRecurDateThisOnly");
  const delRecurDateFollowing = document.getElementById("delRecurDateFollowing");

  const subDisplay = ev.teacher ? `${ev.sub} (Prof. ${ev.teacher})` : ev.sub;
  if (delRecurSub) delRecurSub.innerText = subDisplay;
  if (delRecurIco) delRecurIco.innerText = meta.ico || "📚";
  if (delRecurFreqSubtitle) delRecurFreqSubtitle.innerText = `Séance récurrente (${ev.freq || "Chaque semaine"})`;
  if (delRecurDateInfo) {
    delRecurDateInfo.innerText = `🗓️ ${formattedDateStr} • ⏰ ${formatM(ev.s)} - ${formatM(ev.e)}`;
  }
  if (delRecurDateThisOnly) delRecurDateThisOnly.innerText = formattedDateShort;
  if (delRecurDateFollowing) delRecurDateFollowing.innerText = formattedDateShort;

  window.openModal("deleteRecurringModal");
}

export async function confirmDeleteSessionOccurrence(mode) {
  if (state.isReadOnly || !activeDetailSessionId) return;
  const ev = state.db.find((e) => e.id === activeDetailSessionId);
  if (!ev) {
    window.closeModal("deleteRecurringModal");
    return;
  }

  const dateKey = activeDetailSessionDate || getSessionDateKey(ev.day);
  showLoading("Suppression...");

  try {
    if (mode === "this_only") {
      // Option 1 : Supprimer cette séance uniquement (ne touche ni avant ni après)
      await set(ref(database, getStudentPath(`seances/${ev.id}/excludedDates/${dateKey}`)), true);
      if (!ev.excludedDates) ev.excludedDates = {};
      if (Array.isArray(ev.excludedDates)) {
        if (!ev.excludedDates.includes(dateKey)) ev.excludedDates.push(dateKey);
      } else {
        ev.excludedDates[dateKey] = true;
      }

      // Nettoyer les devoirs éventuels pour cette date précise
      const todoKey = `${ev.id}_${dateKey}`;
      await remove(ref(database, getStudentPath(`seances_todos/${todoKey}`)));
      if (state.sessionDateTodos && state.sessionDateTodos[todoKey]) {
        delete state.sessionDateTodos[todoKey];
      }

    } else if (mode === "this_and_following") {
      // Option 2 : Supprimer cette séance et toutes les suivantes
      // Définit untilDate = dateKey. Toutes les dates strictement avant dateKey restent visibles dans l'historique !
      await update(ref(database, getStudentPath(`seances/${ev.id}`)), {
        untilDate: dateKey,
      });
      ev.untilDate = dateKey;

      // Nettoyer les devoirs pour cette date et les dates futures
      if (state.sessionDateTodos) {
        for (const [key, tObj] of Object.entries(state.sessionDateTodos)) {
          if (tObj && tObj.sessionId === ev.id && tObj.date && tObj.date >= dateKey) {
            delete state.sessionDateTodos[key];
            await remove(ref(database, getStudentPath(`seances_todos/${key}`)));
          }
        }
      }

    } else if (mode === "all") {
      // Option 3 : Supprimer toute la série (passée, présente et future)
      await remove(ref(database, getStudentPath(`seances/${ev.id}`)));
      state.db = state.db.filter((e) => e.id !== ev.id);

      // Nettoyer tous les devoirs associés à cette séance
      if (state.sessionDateTodos) {
        for (const [key, tObj] of Object.entries(state.sessionDateTodos)) {
          if (tObj && tObj.sessionId === ev.id) {
            delete state.sessionDateTodos[key];
            await remove(ref(database, getStudentPath(`seances_todos/${key}`)));
          }
        }
      }
    }

    hideLoading();
    window.closeModal("deleteRecurringModal");
    window.closeModal("sessionDetailModal");
    render();
  } catch (err) {
    hideLoading();
    alert("Erreur lors de la suppression : " + err.message);
  }
}

// --- EXAMENS ET DEVOIRS ---
export function saveExam() {
  if (state.isReadOnly) return alert("Accès en lecture seule.");
  const sub = document.getElementById("exSub")?.value;
  const type = document.getElementById("exType")?.value;
  const date = document.getElementById("exDate")?.value;
  const desc = document.getElementById("exDesc")?.value.trim();

  if (!sub || !date) return alert("Veuillez remplir la matière et la date.");

  const newId = Date.now().toString();
  const examObj = {
    id: newId,
    sub,
    type,
    date,
    desc,
  };

  set(ref(database, getStudentPath("examens/" + newId)), examObj);

  const dInp = document.getElementById("exDesc");
  if (dInp) dInp.value = "";
  window.closeModal("addExamModal");
}

export function renderExams() {
  const container = document.getElementById("examsList") || document.getElementById("examsListContainer");
  if (!container) return;
  container.innerHTML = "";

  if (!state.examsDb.length) {
    container.innerHTML = `
      <div style="grid-column: 1 / -1; text-align:center; padding:50px 20px; color:var(--muted); font-size:13.5px; background:var(--card); border:1.5px dashed var(--dash); border-radius:16px;">
        📝 <b>Aucun devoir ou examen planifié pour le moment.</b><br>
        Cliquez sur <b>« + Ajouter un Examen »</b> pour inscrire vos DS et Devoirs de Synthèse.
      </div>`;
    return;
  }

  const sorted = [...state.examsDb].sort((a, b) => new Date(a.date) - new Date(b.date));

  sorted.forEach((ex) => {
    const meta = getSubjectMeta(ex.sub);
    const dateObj = new Date(ex.date);
    const formattedDate = !isNaN(dateObj.getTime())
      ? dateObj.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
      : ex.date;

    const card = document.createElement("div");
    card.className = `bac-exam-box ${meta.cls}`;
    card.style.background = "var(--card)";
    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
        <div>
          <div style="font-weight:900; font-size:15px; color:var(--text);">${meta.ico} ${escapeHtml(ex.sub)}</div>
          <div style="font-size:12px; color:var(--primary); font-weight:800; margin-top:2px;">${escapeHtml(ex.type)}</div>
        </div>
        <span style="font-size:11px; font-weight:800; background:var(--dash); color:var(--text); padding:4px 10px; border-radius:99px; white-space:nowrap;">📅 ${escapeHtml(formattedDate)}</span>
      </div>
      ${ex.desc ? `<div style="font-size:12px; opacity:0.9; line-height:1.4; color:var(--text); background:var(--dash); padding:8px 12px; border-radius:10px;">📖 <b>Programme :</b> ${escapeHtml(ex.desc)}</div>` : ""}
      ${
        !state.isReadOnly
          ? `<div style="display:flex; justify-content:flex-end; border-top:1px solid var(--dash); padding-top:8px; margin-top:4px;">
              <button class="btn-action" style="color:#ef4444; border-color:#fca5a5; font-size:11.5px; padding:4px 10px;" onclick="window.deleteExam('${escapeJs(ex.id)}')">🗑️ Supprimer</button>
            </div>`
          : ""
      }
    `;
    container.appendChild(card);
  });
}

export function deleteExam(id) {
  if (state.isReadOnly) return;
  window.showStyledConfirm(
    "Supprimer l'examen",
    "Voulez-vous supprimer ce devoir / examen ?",
    "📝",
    () => {
      remove(ref(database, getStudentPath("examens/" + id)));
    }
  );
}

// --- STATS, MINUTEUR ET STREAKS ---
export function renderStatsData() {
  const filter = document.getElementById("statsFilterType")?.value || "Maison";
  const subjectsMap = {};
  let totalMinutes = 0;

  // Seulement les séances qui ont lieu dans la semaine affichée (ni annulées, ni terminées, ni d'une autre semaine)
  state.db.filter((ev) => shouldShowSession(ev, ev.day, state.currentMonday)).forEach((ev) => {
    const isHome = ev.type && ev.type.toLowerCase().includes("maison");
    const isOnline = ev.type && ev.type.toLowerCase().includes("ligne");

    if (filter === "Maison" && !isHome) return;
    if (filter === "Autonomie" && !isHome && !isOnline) return;

    const meta = getSubjectMeta(ev.sub);
    const dur = Math.max(0, ev.e - ev.s);
    subjectsMap[meta.name] = (subjectsMap[meta.name] || 0) + dur;
    totalMinutes += dur;
  });

  const cont = document.getElementById("statsContent");
  if (!cont) return;
  cont.innerHTML = "";

  const totHours = (totalMinutes / 60).toFixed(1);

  // Carte de synthèse
  const summaryCard = document.createElement("div");
  summaryCard.style.cssText = "background: linear-gradient(135deg, #0284c7, #4f46e5); color: white; border-radius: 16px; padding: 18px 22px; display: flex; justify-content: space-between; align-items: center; box-shadow: var(--shadow-md); margin-bottom: 10px;";
  summaryCard.innerHTML = `
    <div>
      <div style="font-size: 13px; opacity: 0.9; font-weight: 700;">Volume de travail hebdomadaire :</div>
      <div style="font-family: 'JetBrains Mono', monospace; font-size: 30px; font-weight: 900;">${totHours} Heures</div>
    </div>
    <div style="background: rgba(255, 255, 255, 0.2); padding: 8px 16px; border-radius: 99px; font-weight: 800; font-size: 13px;">
      ${filter === "Maison" ? "🏠 À la maison" : filter === "Autonomie" ? "⚡ Autonomie" : "🌐 Totalité"}
    </div>
  `;
  cont.appendChild(summaryCard);

  const sorted = Object.entries(subjectsMap).sort((a, b) => b[1] - a[1]);

  if (!sorted.length) {
    cont.innerHTML += '<div style="text-align:center; padding:30px; color:var(--muted); font-size:13px; background:var(--card); border:1.5px dashed var(--dash); border-radius:14px;">☕ Aucune séance enregistrée pour ce filtre.</div>';
    return;
  }

  const listCard = document.createElement("div");
  listCard.style.cssText = "background: var(--card); border: 1.5px solid var(--dash); border-radius: 16px; padding: 18px; display: flex; flex-direction: column; gap: 14px; box-shadow: var(--shadow-sm);";

  sorted.forEach(([name, mins]) => {
    const meta = getSubjectMeta(name);
    const hours = (mins / 60).toFixed(1);
    const pct = totalMinutes > 0 ? Math.round((mins / totalMinutes) * 100) : 0;

    listCard.innerHTML += `
      <div style="display:flex; flex-direction:column; gap:6px;">
        <div style="display:flex; justify-content:space-between; font-size:13px; font-weight:800;">
          <span style="color:var(--text);">${meta.ico} ${escapeHtml(name)}</span>
          <span style="color:var(--primary); font-family:'JetBrains Mono', monospace;">${hours}h (${pct}%)</span>
        </div>
        <div style="height:10px; background:var(--dash); border-radius:99px; overflow:hidden;">
          <div style="height:100%; width:${pct}%; background:linear-gradient(90deg, var(--primary), #6366f1); border-radius:99px; transition:width 0.4s ease;"></div>
        </div>
      </div>
    `;
  });
  cont.appendChild(listCard);
}

export function openStats() {
  renderStatsData();
  if (window.renderGoals) window.renderGoals();
  window.openOverlay("statsOverlay");
}

export function renderTimer() {
  const h = Math.floor(timerSeconds / 3600);
  const m = Math.floor((timerSeconds % 3600) / 60);
  const s = timerSeconds % 60;
  const disp = document.getElementById("timerDisplay");
  if (disp) {
    if (h > 0) {
      disp.innerText = `${h < 10 ? "0" + h : h}:${m < 10 ? "0" + m : m}:${s < 10 ? "0" + s : s}`;
    } else {
      disp.innerText = `${m < 10 ? "0" + m : m}:${s < 10 ? "0" + s : s}`;
    }
  }
}

export function openTimer() {
  window.openOverlay("timerOverlay");
  if (!timerRunning) {
    setCustomTimer();
  } else {
    renderTimer();
  }
}

export function setTimerPreset(h, m) {
  const hInp = document.getElementById("tHours");
  const mInp = document.getElementById("tMinutes");
  if (hInp) hInp.value = h;
  if (mInp) mInp.value = m;
  setCustomTimer();
}

export function setCustomTimer() {
  if (timerRunning) {
    clearInterval(timerInterval);
    timerRunning = false;
    const btn = document.getElementById("btnTimerStart") || document.getElementById("btnTimerToggle");
    if (btn) {
      btn.innerText = "Lancer ▶️";
      btn.style.background = "#10b981";
    }
  }

  const hInp = document.getElementById("tHours");
  const mInp = document.getElementById("tMinutes");
  const h = parseInt(hInp ? hInp.value : "1", 10) || 0;
  const m = parseInt(mInp ? mInp.value : "30", 10) || 0;

  let total = (h * 60 + m) * 60;
  if (total <= 0) {
    total = 25 * 60;
    if (mInp) mInp.value = "25";
  }

  timerInitialSeconds = total;
  timerSeconds = total;
  renderTimer();
}

export function toggleTimer() {
  const btn = document.getElementById("btnTimerStart") || document.getElementById("btnTimerToggle");
  if (timerRunning) {
    clearInterval(timerInterval);
    timerRunning = false;
    if (btn) {
      btn.innerText = "Reprendre ▶️";
      btn.style.background = "#10b981";
    }
  } else {
    if (timerSeconds <= 0) {
      setCustomTimer();
    }
    timerRunning = true;
    if (btn) {
      btn.innerText = "Pause ⏸️";
      btn.style.background = "#f59e0b";
    }
    timerInterval = setInterval(() => {
      if (timerSeconds > 0) {
        timerSeconds--;
        renderTimer();
      } else {
        clearInterval(timerInterval);
        timerRunning = false;
        alert("⏰ Session de travail terminée ! Bravo pour votre concentration.");
        if (btn) {
          btn.innerText = "Lancer ▶️";
          btn.style.background = "#10b981";
        }
        timerSeconds = timerInitialSeconds;
        renderTimer();
      }
    }, 1000);
  }
}

export function resetTimer() {
  clearInterval(timerInterval);
  timerRunning = false;
  const btn = document.getElementById("btnTimerStart") || document.getElementById("btnTimerToggle");
  if (btn) {
    btn.innerText = "Lancer ▶️";
    btn.style.background = "#10b981";
  }
  setCustomTimer();
}

export function updateBacCountdown() {
  const now = new Date();
  let bacYear = now.getFullYear();
  let bacDate = new Date(`${bacYear}-06-10T08:00:00`);
  if (now > bacDate) {
    bacYear += 1;
    bacDate = new Date(`${bacYear}-06-10T08:00:00`);
  }
  const diff = bacDate - now;

  const el = document.getElementById("bacCountdownText") || document.getElementById("bacCountdownDisplay");
  if (!el) return;

  if (diff <= 0) {
    el.innerText = "🎓 Épreuves en cours ! Bon courage !";
    return;
  }

  const d = Math.floor(diff / (1000 * 60 * 60 * 24));
  const h = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
  const m = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

  el.innerText = `⏳ J-${d} • ${h}h ${m}m restants (${bacYear})`;
}

export function updateHomeStreak() {
  const badgeVal = document.getElementById("streakDaysCount");
  const daysWithHome = new Set();
  state.db.forEach((ev) => {
    if (shouldShowSession(ev, ev.day, state.currentMonday)) {
      if (ev.type && (ev.type.includes("maison") || ev.type.includes("ligne"))) {
        daysWithHome.add(ev.day);
      }
    }
  });

  const count = daysWithHome.size;
  if (badgeVal) badgeVal.innerText = count;
}

// --- PARTAGE ET COPIE DE PLANNING ENTRE COMPTES (CODE DE PARTAGE) ---
export function openShareScheduleModal() {
  const code =
    (state.currentUserProfile && state.currentUserProfile.parentLinkCode) ||
    (state.currentUser && state.currentUser.uid ? "BAC-" + state.currentUser.uid.substring(0, 4).toUpperCase() : "BAC-PRO1");

  const displayEl = document.getElementById("myShareScheduleCodeDisplay");
  if (displayEl) displayEl.innerText = code;

  switchShareScheduleTab("myCode");
  window.openModal("shareScheduleModal");
}

export function switchShareScheduleTab(tab) {
  const tabMyCodeBtn = document.getElementById("tabShareMyCodeBtn");
  const tabImportBtn = document.getElementById("tabShareImportBtn");
  const viewMyCode = document.getElementById("viewShareMyCode");
  const viewImport = document.getElementById("viewShareImport");

  if (tabMyCodeBtn) tabMyCodeBtn.classList.toggle("active", tab === "myCode");
  if (tabImportBtn) tabImportBtn.classList.toggle("active", tab === "import");
  if (viewMyCode) viewMyCode.style.display = tab === "myCode" ? "flex" : "none";
  if (viewImport) viewImport.style.display = tab === "import" ? "flex" : "none";
}

export function copyMyShareScheduleCode() {
  const code = document.getElementById("myShareScheduleCodeDisplay")?.innerText;
  if (code) {
    navigator.clipboard.writeText(code);
    alert("📋 Code de partage copié : " + code + "\n\nEnvoyez-le à vos amis pour qu'ils puissent copier votre planning !");
  }
}

export async function importScheduleWithCode() {
  if (state.isReadOnly) return alert("Accès en lecture seule.");
  const codeInp = document.getElementById("importScheduleCodeInput");
  let code = codeInp ? codeInp.value.trim().toUpperCase() : "";
  if (!code) return alert("Veuillez saisir le code de partage d'un camarade (ex: BAC-XXXX).");

  showLoading("Recherche de l'emploi du temps...");
  try {
    let targetUid = null;
    let codeSnap = await get(ref(database, `parent_codes/${code}`));
    if (codeSnap.exists()) {
      targetUid = codeSnap.val();
    } else if (!code.startsWith("BAC-")) {
      const codeSnapWithPrefix = await get(ref(database, `parent_codes/BAC-${code}`));
      if (codeSnapWithPrefix.exists()) {
        targetUid = codeSnapWithPrefix.val();
      }
    }

    if (!targetUid) {
      hideLoading();
      return alert("⚠️ Code de planning introuvable. Vérifiez que votre ami vous a bien transmis son code de partage.");
    }

    if (state.currentUser && targetUid === state.currentUser.uid) {
      hideLoading();
      return alert("Vous avez entré votre propre code de partage !");
    }

    const userSnap = await get(ref(database, `users/${targetUid}`));
    const userProfile = userSnap.val() || {};
    const friendName = userProfile.displayName || userProfile.email || "votre camarade";

    const seancesSnap = await get(ref(database, `student_data/${targetUid}/seances`));
    const seancesObj = seancesSnap.val() || {};
    const seancesList = Object.values(seancesObj);

    if (seancesList.length === 0) {
      hideLoading();
      return alert(`L'élève ${friendName} n'a aucune séance enregistrée dans son planning.`);
    }

    hideLoading();

    const replaceMode = document.getElementById("importModeReplace")?.checked === true;
    const confirmTitle = replaceMode ? "Remplacer tout votre planning ?" : "Ajouter au planning existant ?";
    const confirmText = replaceMode
      ? `Attention : Vos séances actuelles seront remplacées par les ${seancesList.length} séances de ${friendName}. Confirmer ?`
      : `Voulez-vous importer les ${seancesList.length} séances de ${friendName} et les ajouter à votre planning ?`;

    window.showStyledConfirm(
      confirmTitle,
      confirmText,
      "📥",
      async () => {
        showLoading("Importation en cours...");
        try {
          if (replaceMode) {
            await set(ref(database, getStudentPath("seances")), null);
          }

          let count = 0;
          const baseMonday = state.currentMonday ? new Date(state.currentMonday) : getMon(new Date());
          for (const seance of seancesList) {
            const dayNum = typeof seance.day === "number" ? seance.day : 0;
            const targetDate = new Date(baseMonday);
            targetDate.setDate(targetDate.getDate() + dayNum);
            const fallbackStartKey = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, "0")}-${String(targetDate.getDate()).padStart(2, "0")}`;

            const newId = Date.now().toString() + Math.floor(Math.random() * 100000);
            const clonedSeance = {
              ...seance,
              id: newId,
              startDate: seance.startDate || fallbackStartKey,
            };
            await set(ref(database, getStudentPath(`seances/${newId}`)), clonedSeance);
            count++;
          }

          hideLoading();
          window.closeModal("shareScheduleModal");
          alert(`🎉 Succès ! ${count} séances de ${friendName} ont été copiées dans votre planning !`);
        } catch (err) {
          hideLoading();
          alert("Erreur lors de la copie : " + err.message);
        }
      }
    );
  } catch (err) {
    hideLoading();
    alert("Erreur de recherche : " + err.message);
  }
}

// Global Window Bindings
window.setLayout = setLayout;
window.render = render;
window.shift = shift;
window.goToToday = goToToday;
window.selectDay = selectDay;
window.clearAllData = clearAllData;
window.clearLyceeData = clearLyceeData;
window.saveEvent = saveEvent;
window.deleteEvent = deleteEvent;
window.openSessionDetails = openSessionDetails;
window.switchSdTab = switchSdTab;
window.onEditSessionTypeChange = onEditSessionTypeChange;
window.onFreqChange = onFreqChange;
window.onEditFreqChange = onEditFreqChange;
window.onRepeatToggle = onRepeatToggle;
window.onPropagationChange = onPropagationChange;
window.updateAddModalDateLock = updateAddModalDateLock;
window.shouldShowSession = shouldShowSession;
window.getWeekNumber = getWeekNumber;
window.getSessionDateKey = getSessionDateKey;
window.saveQuickSessionTodo = saveQuickSessionTodo;
window.updateSdTodoStatusButton = updateSdTodoStatusButton;
window.toggleSdTodoStatus = toggleSdTodoStatus;
window.askTutorAboutSessionTodo = askTutorAboutSessionTodo;
window.toggleSessionTodoDone = toggleSessionTodoDone;
window.handleSaveEditedSession = handleSaveEditedSession;
window.handleDeleteActiveSession = handleDeleteActiveSession;
window.confirmDeleteSessionOccurrence = confirmDeleteSessionOccurrence;
window.saveExam = saveExam;
window.deleteExam = deleteExam;
window.renderExams = renderExams;
window.renderStatsData = renderStatsData;
window.openStats = openStats;
window.openTimer = openTimer;
window.setTimerPreset = setTimerPreset;
window.setCustomTimer = setCustomTimer;
window.toggleTimer = toggleTimer;
window.resetTimer = resetTimer;
window.updateBacCountdown = updateBacCountdown;
window.updateHomeStreak = updateHomeStreak;
window.openShareScheduleModal = openShareScheduleModal;
window.switchShareScheduleTab = switchShareScheduleTab;
window.copyMyShareScheduleCode = copyMyShareScheduleCode;
window.importScheduleWithCode = importScheduleWithCode;
