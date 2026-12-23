// js/auth.js
// Gestion de l'Authentification, des Rôles (Élève / Parent / Admin), Profil et Liaison Parent-Élève

import {
  auth,
  database,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  updateProfile,
  updatePassword,
  sendPasswordResetEmail,
  ref,
  set,
  get,
  update,
  onValue,
} from "./firebase-config.js";
import { state, getStudentPath, showLoading, hideLoading, escapeHtml, escapeJs } from "./state.js?v=21.6";
import { loadAdminKPIs, listenToAnnouncements } from "./admin.js?v=21.6";
import { render } from "./calendar.js?v=21.6";
import { switchTrimester, selectBacSubject } from "./grades.js?v=21.6";

export const MASTER_ADMIN_EMAILS = [
  "ahmedazzouzi72@gmail.com",
  "admin@agenda.tn",
  "admin@planningbac.tn"
];

export function isMasterAdmin(email, uid = "") {
  if (!email && !uid) return false;
  const cleanEmail = (email || "").toLowerCase().trim();
  return MASTER_ADMIN_EMAILS.includes(cleanEmail) || uid === "admin_preconfig";
}

export function showAuthModal() {
  const el = document.getElementById("authOverlay");
  if (el) el.style.display = "flex";
  switchAuthTab("login");
}

export function switchAuthTab(tab) {
  const errDiv = document.getElementById("authErrorMsg");
  const successDiv = document.getElementById("authSuccessMsg");
  if (errDiv) errDiv.style.display = "none";
  if (successDiv && tab !== "login") successDiv.style.display = "none";

  const tabLogin = document.getElementById("tabLoginBtn");
  const tabReg = document.getElementById("tabRegisterBtn");

  if (tabLogin) tabLogin.classList.toggle("active", tab === "login");
  if (tabReg) tabReg.classList.toggle("active", tab === "register");

  const loginForm = document.getElementById("loginForm");
  const regForm = document.getElementById("registerForm");

  if (loginForm) loginForm.style.display = tab === "login" ? "flex" : "none";
  if (regForm) regForm.style.display = tab === "register" ? "flex" : "none";
}

// Rôles ouverts à l'inscription. Un administrateur est désigné autrement (MASTER_ADMIN_EMAILS ou console Firebase).
const REGISTRABLE_ROLES = ["student", "parent"];

export function selectRole(role) {
  if (!REGISTRABLE_ROLES.includes(role)) role = "student";
  state.selectedRegRole = role;
  const optStudent = document.getElementById("roleOpt_student");
  const optParent = document.getElementById("roleOpt_parent");
  const secGroup = document.getElementById("regSectionGroup");

  if (optStudent) optStudent.classList.toggle("active", role === "student");
  if (optParent) optParent.classList.toggle("active", role === "parent");
  if (secGroup) secGroup.style.display = role === "student" ? "block" : "none";
}

export async function handleLogin(e) {
  e.preventDefault();
  const emailInp = document.getElementById("loginEmail");
  const passInp = document.getElementById("loginPassword");
  const email = emailInp ? emailInp.value.trim() : "";
  const pass = passInp ? passInp.value : "";
  const errDiv = document.getElementById("authErrorMsg");
  const successDiv = document.getElementById("authSuccessMsg");

  if (errDiv) errDiv.style.display = "none";
  if (successDiv) successDiv.style.display = "none";

  if (!email || !pass) {
    if (errDiv) {
      errDiv.innerText = "Veuillez saisir votre adresse email et votre mot de passe.";
      errDiv.style.display = "block";
    }
    return;
  }

  try {
    showLoading("Connexion en cours...");
    await signInWithEmailAndPassword(auth, email, pass);
  } catch (err) {
    hideLoading();
    if (errDiv) {
      errDiv.innerText = formatAuthError(err.code || err.message);
      errDiv.style.display = "block";
    }
  }
}

export async function handleRegister(e) {
  e.preventDefault();
  const nameInp = document.getElementById("regName");
  const emailInp = document.getElementById("regEmail");
  const passInp = document.getElementById("regPassword");
  const secInp = document.getElementById("regSection");

  const name = nameInp ? nameInp.value.trim() : "";
  const email = emailInp ? emailInp.value.trim() : "";
  const pass = passInp ? passInp.value : "";
  const section = secInp ? secInp.value : "Mathematiques";

  const errDiv = document.getElementById("authErrorMsg");
  const successDiv = document.getElementById("authSuccessMsg");
  if (errDiv) errDiv.style.display = "none";
  if (successDiv) successDiv.style.display = "none";

  try {
    showLoading("Création de votre compte...");
    const userCredential = await createUserWithEmailAndPassword(auth, email, pass);
    const user = userCredential.user;
    const uid = user.uid;

    await updateProfile(user, { displayName: name });

    const isMaster = isMasterAdmin(email, uid);
    const parentCode = state.selectedRegRole === "student" ? "BAC-" + Math.random().toString(36).substring(2, 6).toUpperCase() : null;

    const profileData = {
      uid: uid,
      email: email,
      displayName: name,
      role: isMaster ? "admin" : REGISTRABLE_ROLES.includes(state.selectedRegRole) ? state.selectedRegRole : "student",
      status: isMaster ? "approved" : "pending",
      section: state.selectedRegRole === "student" ? section : null,
      parentLinkCode: parentCode || null,
      linkedStudents: state.selectedRegRole === "parent" ? [] : null,
      createdAt: Date.now(),
    };

    await set(ref(database, `users/${uid}`), profileData);
    if (parentCode) {
      await set(ref(database, `parent_codes/${parentCode}`), uid);
    }
    hideLoading();

    if (!isMaster) {
      await signOut(auth);
      if (successDiv) {
        successDiv.innerHTML = `⏳ <b>Demande d'inscription envoyée !</b><br>Vos informations ont bien été enregistrées. Votre compte est <b>en attente d'approbation par l'administrateur</b>. Vous pourrez vous connecter dès que l'admin aura validé votre accès.`;
        successDiv.style.display = "block";
      }
      switchAuthTab("login");
    }
  } catch (err) {
    hideLoading();
    if (errDiv) {
      errDiv.innerText = formatAuthError(err.code || err.message);
      errDiv.style.display = "block";
    }
  }
}

export async function handleLogout() {
  window.showStyledConfirm(
    "Déconnexion",
    "Voulez-vous vraiment vous déconnecter de votre compte ?",
    "🚪",
    async () => {
      detachAllDataListeners();
      await signOut(auth);
    }
  );
}

export function formatAuthError(code = "") {
  if (code.includes("user-not-found") || code.includes("wrong-password") || code.includes("invalid-credential"))
    return "Identifiants invalides ou mot de passe incorrect.";
  if (code.includes("email-already-in-use")) return "Cette adresse email est déjà enregistrée. Veuillez vous connecter.";
  if (code.includes("weak-password")) return "Le mot de passe doit contenir au moins 6 caractères.";
  return "Erreur : " + code;
}

export async function loadUserProfile(uid) {
  try {
    showLoading("Chargement de votre profil et de votre emploi du temps...");
    
    // Définition immédiate de l'UID actif et attachement des écouteurs de données
    state.activeStudentUid = uid;
    state.isReadOnly = false;
    attachStudentDataListeners(uid);

    let userSnap = null;
    try {
      userSnap = await get(ref(database, `users/${uid}`));
    } catch (dbErr) {
      console.warn("Erreur lecture Firebase Database profil:", dbErr);
    }

    const email = state.currentUser?.email || "";
    const isMaster = isMasterAdmin(email, uid);

    if (!userSnap || !userSnap.exists()) {
      state.currentUserProfile = {
        uid: uid,
        email: email,
        displayName: state.currentUser?.displayName || email.split("@")[0] || (isMaster ? "Administrateur" : "Nouvel Utilisateur"),
        role: isMaster ? "admin" : "student",
        status: isMaster ? "approved" : "pending",
        parentLinkCode: "BAC-" + Math.random().toString(36).substring(2, 6).toUpperCase(),
        createdAt: Date.now(),
      };
      try {
        await set(ref(database, `users/${uid}`), state.currentUserProfile);
        await set(ref(database, `parent_codes/${state.currentUserProfile.parentLinkCode}`), uid);
      } catch (e) {}
    } else {
      state.currentUserProfile = userSnap.val() || {};
      if (isMaster) {
        state.currentUserProfile.role = "admin";
        state.currentUserProfile.status = "approved";
        try {
          await update(ref(database, `users/${uid}`), {
            role: "admin",
            status: "approved"
          });
        } catch (e) {}
      } else {
        if (!state.currentUserProfile.status) {
          state.currentUserProfile.status = "pending";
        }
        if (!state.currentUserProfile.role) {
          state.currentUserProfile.role = "student";
        }
      }
    }

    // Vérification du statut en attente d'approbation de l'administrateur
    if (state.currentUserProfile.status === "pending") {
      await signOut(auth);
      hideLoading();
      const errDiv = document.getElementById("authErrorMsg");
      if (errDiv) {
        errDiv.innerHTML = "⏳ <b>Compte en attente d'approbation</b><br>Vos informations sont bien enregistrées. L'administrateur doit accepter votre demande avant que vous puissiez vous connecter.";
        errDiv.style.display = "block";
      }
      const authOverlay = document.getElementById("authOverlay");
      const mainApp = document.getElementById("mainAppWrap");
      if (authOverlay) authOverlay.style.display = "flex";
      if (mainApp) mainApp.style.display = "none";
      return;
    }

    if (state.currentUserProfile.status === "rejected") {
      await signOut(auth);
      hideLoading();
      const errDiv = document.getElementById("authErrorMsg");
      if (errDiv) {
        errDiv.innerHTML = "❌ <b>Accès refusé</b> : Cette demande a été refusée par l'administrateur.";
        errDiv.style.display = "block";
      }
      const authOverlay = document.getElementById("authOverlay");
      const mainApp = document.getElementById("mainAppWrap");
      if (authOverlay) authOverlay.style.display = "flex";
      if (mainApp) mainApp.style.display = "none";
      return;
    }

    renderUserProfileBar();

    if (state.currentUserProfile.role === "student") {
      state.activeStudentProfile = state.currentUserProfile;
      state.isReadOnly = false;
      updateReadOnlyUI();
    } else if (state.currentUserProfile.role === "parent") {
      state.isReadOnly = true;
      updateReadOnlyUI();
      await setupParentDashboard();
    } else if (state.currentUserProfile.role === "admin") {
      state.activeStudentProfile = state.currentUserProfile;
      state.isReadOnly = false;
      updateReadOnlyUI();
      loadAdminKPIs();
    }

    try {
      listenToAnnouncements();
    } catch (e) {}
    try {
      render();
    } catch (e) {}

    const authOverlay = document.getElementById("authOverlay");
    const mainApp = document.getElementById("mainAppWrap");
    if (authOverlay) authOverlay.style.display = "none";
    if (mainApp) mainApp.style.display = "flex";
  } catch (e) {
    console.error("Erreur chargement profil:", e);
  } finally {
    const authOverlay = document.getElementById("authOverlay");
    const mainApp = document.getElementById("mainAppWrap");
    if (state.currentUser && (!state.currentUserProfile || (state.currentUserProfile.status !== "pending" && state.currentUserProfile.status !== "rejected"))) {
      if (authOverlay) authOverlay.style.display = "none";
      if (mainApp) mainApp.style.display = "flex";
    }
    hideLoading();
  }
}

export function renderUserProfileBar() {
  const nameEl = document.getElementById("userNameLabel");
  const roleBadge = document.getElementById("userRoleBadge");
  const avatarEl = document.getElementById("userAvatarIco");

  if (nameEl) nameEl.innerText = state.currentUserProfile.displayName || state.currentUserProfile.email;
  if (roleBadge) roleBadge.className = `role-badge role-${state.currentUserProfile.role}`;

  const roleLabels = {
    student: `🎓 Élève (${state.currentUserProfile.section || "Maths"})`,
    parent: "👨‍👩‍👧 Parent d'élève",
    admin: "🛡️ ADMINISTRATEUR",
  };
  if (roleBadge) roleBadge.innerText = roleLabels[state.currentUserProfile.role] || "UTILISATEUR";

  const firstLetter = (state.currentUserProfile.displayName || "U")[0].toUpperCase();
  if (avatarEl) avatarEl.innerText = firstLetter;

  const btnParent = document.getElementById("btnMyParentCode");
  const pCtrl = document.getElementById("parentChildControls");
  const hubShare = document.getElementById("btnHubShareSchedule");
  const hubLinkChild = document.getElementById("btnHubLinkChild");
  const isParent = state.currentUserProfile.role === "parent";
  const isAdmin =
    state.currentUserProfile.role === "admin" ||
    isMasterAdmin(state.currentUser?.email, state.currentUser?.uid) ||
    (state.currentUser?.email && state.currentUser.email.toLowerCase().includes("ahmedazzouzi72"));

  if (btnParent) btnParent.style.display = state.currentUserProfile.role === "student" || isAdmin ? "inline-flex" : "none";
  if (pCtrl) pCtrl.style.display = isParent ? "inline-flex" : "none";
  if (hubShare) hubShare.style.display = isParent ? "none" : "flex";
  if (hubLinkChild) hubLinkChild.style.display = isParent ? "flex" : "none";
  const btnAdminNav = document.getElementById("btnAdminConsoleNav");
  if (btnAdminNav) btnAdminNav.style.display = isAdmin ? "inline-flex" : "none";

  const btnJarvisNav = document.getElementById("btnJarvisAdmin");
  if (btnJarvisNav) btnJarvisNav.style.display = isAdmin ? "inline-flex" : "none";

  const hubAdminCard = document.getElementById("btnHubAdminConsole");
  if (hubAdminCard) hubAdminCard.style.display = isAdmin ? "flex" : "none";

  const pCodeDisp = document.getElementById("myParentCodeDisplay");
  if (pCodeDisp && state.currentUserProfile.parentLinkCode) {
    pCodeDisp.innerText = state.currentUserProfile.parentLinkCode;
  }

  const fabTutor = document.getElementById("btnOpenTutorFab");
  if (fabTutor) {
    const isTutorActive = state.currentUserProfile.role === "admin" || state.currentUserProfile.tutorAiEnabled !== false;
    fabTutor.style.display = isTutorActive ? "flex" : "none";
  }
}

export function openUserProfileModal() {
  if (!state.currentUser || !state.currentUserProfile) {
    showAuthModal();
    return;
  }

  const hName = document.getElementById("profHeaderName");
  const hEmail = document.getElementById("profHeaderEmail");
  const uidCode = document.getElementById("profUidCode");

  if (hName) hName.innerText = state.currentUserProfile.displayName || state.currentUser.email;
  if (hEmail) hEmail.innerText = state.currentUser.email;
  if (uidCode) uidCode.innerText = state.currentUser.uid;

  const roleBadges = {
    student: { label: "ÉLÈVE", cls: "role-student", ico: "🎓" },
    parent: { label: "PARENT", cls: "role-parent", ico: "👨‍👩‍👧" },
    admin: { label: "ADMIN", cls: "role-admin", ico: "🛡️" },
  };
  const rInfo = roleBadges[state.currentUserProfile.role] || { label: "UTILISATEUR", cls: "role-student", ico: "👤" };
  const roleBadge = document.getElementById("profRoleBadge");
  const avatarCir = document.getElementById("profAvatarCircle");

  if (roleBadge) {
    roleBadge.className = `role-badge ${rInfo.cls}`;
    roleBadge.innerText = rInfo.label;
  }
  if (avatarCir) avatarCir.innerText = rInfo.ico;

  const d = state.currentUserProfile.createdAt ? new Date(state.currentUserProfile.createdAt) : null;
  const cDateEl = document.getElementById("profCreatedDate");
  if (cDateEl) {
    cDateEl.innerText = d
      ? d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
      : "Récemment";
  }

  if (!state.currentUserProfile.parentLinkCode && (state.currentUserProfile.role === "student" || state.currentUserProfile.role === "admin")) {
    state.currentUserProfile.parentLinkCode = "BAC-" + Math.random().toString(36).substring(2, 6).toUpperCase();
    set(ref(database, `users/${state.currentUser.uid}/parentLinkCode`), state.currentUserProfile.parentLinkCode);
    set(ref(database, `parent_codes/${state.currentUserProfile.parentLinkCode}`), state.currentUser.uid);
  }

  const isParent = state.currentUserProfile.role === "parent";
  const pCodeRow = document.getElementById("profParentCodeRow");
  const pCodeVal = document.getElementById("profParentCodeVal");
  const pLinkedRow = document.getElementById("profParentLinkedRow");

  if (pCodeRow) {
    if (!isParent && state.currentUserProfile.parentLinkCode) {
      pCodeRow.style.display = "flex";
      if (pCodeVal) pCodeVal.innerText = state.currentUserProfile.parentLinkCode;
    } else {
      pCodeRow.style.display = "none";
    }
  }

  if (pLinkedRow) {
    pLinkedRow.style.display = isParent ? "flex" : "none";
    if (isParent) {
      renderParentLinkedStudentsList();
    }
  }

  const inName = document.getElementById("profInputName");
  if (inName) inName.value = state.currentUserProfile.displayName || "";
  const secGroup = document.getElementById("profSectionGroup");
  if (secGroup) secGroup.style.display = state.currentUserProfile.role === "student" || state.currentUserProfile.role === "admin" ? "block" : "none";
  const secSelect = document.getElementById("profInputSection");
  if (secSelect) secSelect.value = state.currentUserProfile.section || "Mathematiques";

  const passMsg = document.getElementById("profPassMsg");
  if (passMsg) passMsg.style.display = "none";
  const pNew = document.getElementById("profNewPass");
  const pConf = document.getElementById("profConfirmPass");
  if (pNew) pNew.value = "";
  if (pConf) pConf.value = "";

  window.openModal("userProfileModal");
}

export function copyMyUid() {
  if (!state.currentUser) return;
  navigator.clipboard.writeText(state.currentUser.uid);
  alert("📋 Identifiant unique (UID) copié dans le presse-papier :\n" + state.currentUser.uid);
}

export function copyMyParentCode() {
  if (!state.currentUserProfile || !state.currentUserProfile.parentLinkCode) return;
  const code = state.currentUserProfile.parentLinkCode;
  navigator.clipboard.writeText(code);
  alert(`📋 Code de liaison copié dans le presse-papier :\n${code}\n\n💡 Donnez ce code à vos parents pour qu'ils puissent suivre votre planning et vos résultats.`);
}

export async function handleUpdateProfileInfo(e) {
  e.preventDefault();
  if (!state.currentUser || !state.currentUserProfile) return;

  const newName = document.getElementById("profInputName")?.value.trim();
  const newSection = document.getElementById("profInputSection")?.value;
  const feedback = document.getElementById("profInfoMsg");

  if (!newName) return;

  showLoading("Mise à jour du profil...");
  try {
    await updateProfile(state.currentUser, { displayName: newName });
    await set(ref(database, `users/${state.currentUser.uid}/displayName`), newName);
    if (state.currentUserProfile.role === "student" || state.currentUserProfile.role === "admin") {
      await set(ref(database, `users/${state.currentUser.uid}/section`), newSection);
      state.currentUserProfile.section = newSection;
    }
    state.currentUserProfile.displayName = newName;
    renderUserProfileBar();
    hideLoading();

    if (feedback) {
      feedback.style.display = "block";
      feedback.style.background = "#ecfdf5";
      feedback.style.color = "#047857";
      feedback.innerText = "✨ Vos informations ont été mises à jour avec succès !";
      setTimeout(() => {
        feedback.style.display = "none";
      }, 3000);
    } else {
      alert("✨ Informations enregistrées !");
    }
  } catch (err) {
    hideLoading();
    alert("Erreur de mise à jour : " + err.message);
  }
}

export async function handleUpdatePassword(e) {
  e.preventDefault();
  if (!state.currentUser) return;

  const newPass = document.getElementById("profNewPass")?.value;
  const confPass = document.getElementById("profConfirmPass")?.value;
  const passMsg = document.getElementById("profPassMsg");
  if (passMsg) passMsg.style.display = "none";

  if (!newPass || newPass.length < 6) {
    if (passMsg) {
      passMsg.style.display = "block";
      passMsg.style.background = "#fff1f2";
      passMsg.style.color = "#be123c";
      passMsg.innerText = "⚠️ Le mot de passe doit contenir au moins 6 caractères.";
    }
    return;
  }

  if (newPass !== confPass) {
    if (passMsg) {
      passMsg.style.display = "block";
      passMsg.style.background = "#fff1f2";
      passMsg.style.color = "#be123c";
      passMsg.innerText = "⚠️ Les deux mots de passe ne correspondent pas.";
    }
    return;
  }

  showLoading("Changement de mot de passe...");
  try {
    await updatePassword(state.currentUser, newPass);
    hideLoading();
    if (passMsg) {
      passMsg.style.display = "block";
      passMsg.style.background = "#ecfdf5";
      passMsg.style.color = "#047857";
      passMsg.innerText = "🎉 Votre mot de passe a été modifié avec succès !";
    }
    const pNew = document.getElementById("profNewPass");
    const pConf = document.getElementById("profConfirmPass");
    if (pNew) pNew.value = "";
    if (pConf) pConf.value = "";
  } catch (err) {
    hideLoading();
    if (passMsg) {
      passMsg.style.display = "block";
      passMsg.style.background = "#fff1f2";
      passMsg.style.color = "#be123c";
      if (err.code === "auth/requires-recent-login") {
        passMsg.innerHTML = "⚠️ Pour votre sécurité, veuillez vous <b>reconnecter</b> avant de pouvoir changer votre mot de passe, ou utilisez le bouton <i>'Lien par email'</i>.";
      } else {
        passMsg.innerText = "Erreur : " + err.message;
      }
    }
  }
}

export async function sendResetPassEmail() {
  if (!state.currentUser || !state.currentUser.email) return;
  window.showStyledConfirm(
    "Réinitialiser le mot de passe",
    `Envoyer un lien officiel de réinitialisation à l'adresse :\n${state.currentUser.email} ?`,
    "🔑",
    async () => {
      showLoading("Envoi du lien...");
      try {
        await sendPasswordResetEmail(auth, state.currentUser.email);
        hideLoading();
        alert(`✉️ Un email de réinitialisation sécurisé a été envoyé à :\n${state.currentUser.email}\n\nVérifiez votre boîte de réception (et vos spams).`);
      } catch (err) {
        hideLoading();
        alert("Erreur d'envoi de l'email : " + err.message);
      }
    }
  );
}

export function updateReadOnlyUI() {
  const banner = document.getElementById("viewContextBanner");
  const isConsultation = state.isReadOnly;
  const isParent = state.currentUserProfile?.role === "parent";

  if (banner) banner.style.display = isConsultation ? "flex" : "none";
  const btnReset = document.getElementById("bannerBtnResetOwn");
  const btnAddChild = document.getElementById("bannerBtnAddChild");
  if (btnReset) btnReset.style.display = isParent ? "none" : (isConsultation ? "inline-flex" : "none");
  if (btnAddChild) btnAddChild.style.display = isParent ? "inline-flex" : "none";

  // Le bouton « Nouvel objectif » suit la même règle que les autres actions de l'élève
  document.querySelectorAll(".student-action-btn, .btn-add-goal-highlight").forEach((btn) => {
    btn.style.display = isConsultation ? "none" : "";
  });
}

export function openStudentCodeModal() {
  window.openModal("studentCodeModal");
}

export function openLinkChildModal() {
  const codeInp = document.getElementById("childLinkInput");
  if (codeInp) {
    codeInp.value = "";
  }
  window.openModal("linkChildModal");
  setTimeout(() => {
    if (codeInp) codeInp.focus();
  }, 100);
}

export function copyParentCode() {
  const code = document.getElementById("myParentCodeDisplay")?.innerText;
  if (code) {
    navigator.clipboard.writeText(code);
    alert("✨ Code copié dans le presse-papier !");
  }
}

export async function linkChildWithCode() {
  const codeInp = document.getElementById("childLinkInput");
  let code = codeInp ? codeInp.value.trim().toUpperCase() : "";
  if (!code) return alert("Veuillez saisir le code de l'élève (ex: BAC-XXXX).");

  showLoading("Recherche du compte élève...");
  try {
    let codeSnap = await get(ref(database, `parent_codes/${code}`));
    if (!codeSnap.exists() && !code.startsWith("BAC-")) {
      codeSnap = await get(ref(database, `parent_codes/BAC-${code}`));
    }
    if (!codeSnap.exists()) {
      hideLoading();
      return alert("⚠️ Code introuvable. Vérifiez le code fourni par l'élève dans son profil (format: BAC-XXXX).");
    }

    const studentUid = codeSnap.val();
    if (state.currentUser && studentUid === state.currentUser.uid) {
      hideLoading();
      return alert("⚠️ Vous ne pouvez pas lier votre propre compte en tant qu'élève.");
    }

    const currentLinked = Array.isArray(state.currentUserProfile.linkedStudents)
      ? [...state.currentUserProfile.linkedStudents]
      : [];

    if (!currentLinked.includes(studentUid)) {
      currentLinked.push(studentUid);
      await set(ref(database, `users/${state.currentUser.uid}/linkedStudents`), currentLinked);
      state.currentUserProfile.linkedStudents = currentLinked;
    }

    hideLoading();
    if (codeInp) codeInp.value = "";
    window.closeModal("linkChildModal");
    await setupParentDashboard(studentUid);
    updateReadOnlyUI();

    if (document.getElementById("userProfileModal")?.style.display === "flex") {
      openUserProfileModal();
    }

    alert("🎉 Élève associé avec succès à votre compte parent !");
  } catch (err) {
    hideLoading();
    alert("Erreur lors de la liaison : " + err.message);
  }
}

export async function unlinkChild(studentUid) {
  if (!state.currentUser || !state.currentUserProfile) return;
  window.showStyledConfirm(
    "Dissocier l'élève",
    "Êtes-vous sûr de vouloir dissocier cet élève de votre compte parent ?",
    "⚠️",
    async () => {
      showLoading("Dissociation en cours...");
      try {
        const currentLinked = (state.currentUserProfile.linkedStudents || []).filter((id) => id !== studentUid);
        await set(ref(database, `users/${state.currentUser.uid}/linkedStudents`), currentLinked);
        state.currentUserProfile.linkedStudents = currentLinked;
        hideLoading();
        alert("✅ Élève dissocié avec succès.");
        await setupParentDashboard();
        if (document.getElementById("userProfileModal")?.style.display === "flex") {
          openUserProfileModal();
        }
      } catch (err) {
        hideLoading();
        alert("Erreur lors de la dissociation : " + err.message);
      }
    }
  );
}

export async function renderParentLinkedStudentsList() {
  const container = document.getElementById("profParentLinkedStudentsList");
  if (!container) return;
  const linked = state.currentUserProfile?.linkedStudents || [];
  if (linked.length === 0) {
    container.innerHTML = `
      <div style="font-size: 11.5px; color: var(--muted); font-style: italic; padding: 4px 0;">
        👶 Aucun élève lié à ce compte. Cliquez sur <b>'+ Lier un élève'</b> pour entrer son code.
      </div>
    `;
    return;
  }

  container.innerHTML = '<div style="font-size: 11px; color: var(--muted); margin-bottom: 4px; font-weight: 700;">Élèves suivis :</div>';
  for (const sUid of linked) {
    let name = sUid;
    let section = "";
    try {
      const snap = await get(ref(database, `users/${sUid}`));
      const p = snap.val();
      if (p) {
        name = p.displayName || p.email || sUid;
        section = p.section ? ` • ${p.section}` : "";
      }
    } catch (e) {}

    const item = document.createElement("div");
    item.style.cssText = "display: flex; justify-content: space-between; align-items: center; background: var(--card); border: 1px solid var(--dash); border-radius: 8px; padding: 6px 10px; margin-bottom: 4px; font-size: 12px;";
    item.innerHTML = `
      <div style="display: flex; align-items: center; gap: 6px; font-weight: 700; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
        <span>🎓</span>
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${escapeHtml(name)}<small style="color:var(--muted);font-weight:600;">${escapeHtml(section)}</small></span>
      </div>
      <button type="button" class="btn-action" style="padding: 3px 8px; font-size: 11px; font-weight: 700; background: rgba(239, 68, 68, 0.1); color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.25); border-radius: 6px; cursor: pointer; flex-shrink: 0;" onclick="window.unlinkChild('${escapeJs(sUid)}')" title="Dissocier cet élève">
        🗑️ Dissocier
      </button>
    `;
    container.appendChild(item);
  }
}

export async function setupParentDashboard(preselectedUid = null) {
  state.isReadOnly = true;
  updateReadOnlyUI();

  const linked = state.currentUserProfile?.linkedStudents || [];
  const selectEl = document.getElementById("parentChildSelect");
  if (!selectEl) return;
  selectEl.innerHTML = "";

  if (linked.length === 0) {
    state.activeStudentUid = null;
    state.activeStudentProfile = null;
    detachAllDataListeners();
    state.db = [];
    state.examsDb = [];
    state.userGrades = {};
    const opt = document.createElement("option");
    opt.value = "";
    opt.innerText = "👶 Aucun enfant lié";
    selectEl.appendChild(opt);

    const bannerText = document.getElementById("viewContextText");
    if (bannerText) {
      bannerText.innerHTML = `👨‍👩‍👧 <b>Espace Parent :</b> Aucun élève lié pour le moment. Cliquez sur <i>'Lier un Élève'</i> pour insérer le code BAC-XXXX.`;
    }
    window.render();
    openLinkChildModal();
    return;
  }

  for (const sUid of linked) {
    let name = sUid;
    try {
      const sSnap = await get(ref(database, `users/${sUid}`));
      const sProfile = sSnap.val();
      if (sProfile) {
        name = (sProfile.displayName || sProfile.email || sUid) + (sProfile.section ? ` (${sProfile.section})` : "");
      }
    } catch (e) {}
    const opt = document.createElement("option");
    opt.value = sUid;
    opt.innerText = name;
    selectEl.appendChild(opt);
  }

  const targetUid = preselectedUid && linked.includes(preselectedUid) ? preselectedUid : linked[0];
  selectEl.value = targetUid;
  await onParentSelectChild(targetUid);
}

export async function onParentSelectChild(sUid) {
  if (!sUid) return;
  state.activeStudentUid = sUid;
  try {
    const sSnap = await get(ref(database, `users/${sUid}`));
    state.activeStudentProfile = sSnap.val();
  } catch (e) {
    state.activeStudentProfile = null;
  }
  const bannerText = document.getElementById("viewContextText");
  if (bannerText) {
    const sName = state.activeStudentProfile?.displayName || state.activeStudentProfile?.email || sUid;
    bannerText.innerText = `👁️ Consultation en direct du planning de : ${sName}`;
  }
  attachStudentDataListeners(sUid);
}

export function detachAllDataListeners() {
  // onValue() renvoie une fonction d'arrêt : l'appeler est la seule façon fiable de couper l'écoute
  state.activeDataListeners.forEach((stopListening) => stopListening());
  state.activeDataListeners = [];
  if (window.detachGoalsFirebaseListener) {
    window.detachGoalsFirebaseListener();
  }
}

export function attachStudentDataListeners(sUid) {
  detachAllDataListeners();

  const seancesRef = ref(database, `student_data/${sUid}/seances`);
  const onSeances = onValue(seancesRef, (snapshot) => {
    state.db = [];
    snapshot.forEach((child) => {
      state.db.push(child.val());
    });
    render();
  });
  state.activeDataListeners.push(onSeances);

  const examsRef = ref(database, `student_data/${sUid}/examens`);
  const onExams = onValue(examsRef, (snapshot) => {
    state.examsDb = [];
    snapshot.forEach((child) => {
      state.examsDb.push(child.val());
    });
    render();
  });
  state.activeDataListeners.push(onExams);

  const notesRef = ref(database, `student_data/${sUid}/notes_trimestrielles`);
  const onNotes = onValue(notesRef, (snapshot) => {
    state.userGrades = snapshot.val() || {};
    switchTrimester(state.currentTrimester);
  });
  state.activeDataListeners.push(onNotes);

  const bacArchiveRef = ref(database, `student_data/${sUid}/bac_archive`);
  const onBac = onValue(bacArchiveRef, (snapshot) => {
    state.bacArchiveData = snapshot.val() || {};
    selectBacSubject(state.currentBacSubjectId);
  });
  state.activeDataListeners.push(onBac);

  const seancesTodosRef = ref(database, `student_data/${sUid}/seances_todos`);
  const onSeancesTodos = onValue(seancesTodosRef, (snapshot) => {
    state.sessionDateTodos = snapshot.val() || {};
    render();
  });
  state.activeDataListeners.push(onSeancesTodos);

  // Écouteur en direct des Objectifs Multi-Échelles : users/${sUid}/repartition_goals
  if (window.attachGoalsFirebaseListener) {
    window.attachGoalsFirebaseListener(sUid);
  }
}

export function resetToOwnSchedule() {
  if (!state.currentUser) return;
  const ownUid = state.currentUser.uid;
  state.activeStudentUid = ownUid;
  state.activeStudentProfile = state.currentUserProfile;
  state.isReadOnly = false;

  const banner = document.getElementById("viewContextBanner");
  if (banner) banner.style.display = "none";

  updateReadOnlyUI();
  attachStudentDataListeners(ownUid);
  render();
}

// Global Window Bindings
window.showAuthModal = showAuthModal;
window.switchAuthTab = switchAuthTab;
window.selectRole = selectRole;
window.handleLogin = handleLogin;
window.handleRegister = handleRegister;
window.handleLogout = handleLogout;
window.logout = handleLogout; // bouton « Déconnexion » du profil
window.openUserProfileModal = openUserProfileModal;
window.copyMyUid = copyMyUid;
window.copyMyParentCode = copyMyParentCode;
window.handleUpdateProfileInfo = handleUpdateProfileInfo;
window.handleUpdatePassword = handleUpdatePassword;
window.sendResetPassEmail = sendResetPassEmail;
window.openStudentCodeModal = openStudentCodeModal;
window.openLinkChildModal = openLinkChildModal;
window.copyParentCode = copyParentCode;
window.linkChildWithCode = linkChildWithCode;
window.unlinkChild = unlinkChild;
window.renderParentLinkedStudentsList = renderParentLinkedStudentsList;
window.onParentSelectChild = onParentSelectChild;
window.updateReadOnlyUI = updateReadOnlyUI;
window.attachStudentDataListeners = attachStudentDataListeners;
window.resetToOwnSchedule = resetToOwnSchedule;
