// js/ai-assistant.js
// Assistant Vocal Multilingue Continu (Tounsi / Arabe / Français), Gemini Pro & Vision Scanner

import { state, escapeHtml } from "./state.js?v=21.5";
import { askGemini, getAiApiKey, getAiModelName, DEFAULT_GEMINI_MODEL, GEMINI_MODELS } from "./gemini.js?v=21.5";
import { executeJarvisCommand } from "./jarvis-engine.js?v=21.5";
import { handleImageUpload } from "./scanner.js?v=21.5";

let selectedAiSpeechLang = "ar-TN";
let aiSpeechRecognition = null;
let isAiSpeechRecording = false;
let accumulatedTranscript = "";

export function openAiSettingsModal() {
  const currentKey = getAiApiKey();
  const currentModel = getAiModelName();

  const keyInput = document.getElementById("aiApiKeyInput");
  if (keyInput) keyInput.value = currentKey;

  const modelSelect = document.getElementById("aiModelSelect");
  const customBox = document.getElementById("customModelBox");
  const customInput = document.getElementById("aiCustomModelInput");

  if (GEMINI_MODELS.includes(currentModel)) {
    if (modelSelect) modelSelect.value = currentModel;
    if (customBox) customBox.style.display = "none";
  } else {
    if (modelSelect) modelSelect.value = "custom";
    if (customBox) customBox.style.display = "flex";
    if (customInput) customInput.value = currentModel;
  }

  const fb = document.getElementById("aiTestFeedback");
  if (fb) fb.style.display = "none";

  window.openModal("aiSettingsModal");
}

export function onAiModelChange(val) {
  const customBox = document.getElementById("customModelBox");
  if (customBox) {
    customBox.style.display = val === "custom" ? "flex" : "none";
  }
}

export function handleSaveAiSettings(e) {
  e.preventDefault();
  const key = document.getElementById("aiApiKeyInput")?.value.trim() || "";
  const modelVal = document.getElementById("aiModelSelect")?.value;
  let finalModel = modelVal;

  if (modelVal === "custom") {
    const customName = document.getElementById("aiCustomModelInput")?.value.trim();
    finalModel = customName || DEFAULT_GEMINI_MODEL;
  }

  localStorage.setItem("gemini_api_key", key);
  localStorage.setItem("gemini_model_name", finalModel);

  window.closeModal("aiSettingsModal");
  alert(`✨ Configuration IA enregistrée avec succès !\nModèle actif : ${finalModel}`);
}

export async function testAiModelConnection() {
  const key = document.getElementById("aiApiKeyInput")?.value.trim();
  const fb = document.getElementById("aiTestFeedback");
  if (!fb) return;

  if (!key) {
    fb.style.display = "block";
    fb.style.background = "#fff1f2";
    fb.style.color = "#be123c";
    fb.innerHTML = "⚠️ Veuillez d'abord renseigner une clé API pour tester la connexion.";
    return;
  }

  const modelVal = document.getElementById("aiModelSelect")?.value;
  let modelToTest = modelVal;
  if (modelVal === "custom") {
    modelToTest = document.getElementById("aiCustomModelInput")?.value.trim() || DEFAULT_GEMINI_MODEL;
  }

  fb.style.display = "block";
  fb.style.background = "#f0f9ff";
  fb.style.color = "#0369a1";
  fb.innerHTML = `⏳ Test de connexion avec le modèle <b>${escapeHtml(modelToTest)}</b>...`;

  try {
    await askGemini({
      apiKey: key,
      model: modelToTest,
      fallback: false,
      timeoutMs: 30000,
      contents: [{ role: "user", parts: [{ text: "Réponds seulement OK." }] }],
    });
    fb.style.background = "#ecfdf5";
    fb.style.color = "#047857";
    fb.innerHTML = `✅ <b>Connexion réussie !</b> Le modèle <code>${escapeHtml(modelToTest)}</code> répond.`;
  } catch (err) {
    fb.style.background = "#fff1f2";
    fb.style.color = "#be123c";
    fb.innerHTML = `❌ ${escapeHtml(err.message)}`;
  }
}

export function setAiDictationLang(lang) {
  selectedAiSpeechLang = lang;
  document.querySelectorAll(".lang-chip").forEach((btn) => btn.classList.remove("active"));
  const chip = document.getElementById(
    lang === "ar-TN"
      ? "langOpt_ar_tn"
      : lang === "fr-FR"
      ? "langOpt_fr_fr"
      : lang === "ar-SA"
      ? "langOpt_ar_sa"
      : "langOpt_en_us"
  );
  if (chip) chip.classList.add("active");

  if (isAiSpeechRecording && aiSpeechRecognition) {
    try {
      aiSpeechRecognition.stop();
    } catch (e) {}
    setTimeout(() => startAiSpeechRecording(), 300);
  }
}

export function voiceInput() {
  if (state.isReadOnly) return alert("Accès en lecture seule.");
  const feedback = document.getElementById("aiFeedbackBox");
  if (feedback) feedback.style.display = "none";
  window.openModal("aiAssistantModal");
  // Démarrage automatique de l'écoute continue à l'ouverture
  setTimeout(() => {
    startAiSpeechRecording();
  }, 250);
}

export function closeAiModal() {
  stopAiSpeechRecording();
  window.closeModal("aiAssistantModal");
}

export function useAiExample(txt) {
  const input = document.getElementById("aiTranscriptInput");
  if (input) input.value = txt;
}

function updateMicUiState(isRecording) {
  const micBtn = document.getElementById("aiModalMicBtn");
  const finishBtn = document.getElementById("btnAiFinishRecording");
  const startBtn = document.getElementById("btnAiStartRecording");

  if (micBtn) {
    if (isRecording) {
      micBtn.classList.add("listening");
      micBtn.innerHTML = "⏹️";
      micBtn.title = "Enregistrement en cours... Cliquez pour arrêter";
    } else {
      micBtn.classList.remove("listening");
      micBtn.innerHTML = "🎙️";
      micBtn.title = "Cliquez pour commencer à parler";
    }
  }

  if (finishBtn) finishBtn.style.display = isRecording ? "inline-flex" : "none";
  if (startBtn) startBtn.style.display = isRecording ? "none" : "inline-flex";
}

export function cleanDuplicateWords(text) {
  if (!text) return "";
  let s = text.trim();
  // 1. Supprime les répétitions de phrases ou groupes de mots consécutifs (ex: "ajoute demain ajoute demain" -> "ajoute demain")
  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/([\p{L}\p{N}]+(?:\s+[\p{L}\p{N}]+){1,8})(?:\s+\1)+(?=\s|$|[.,!?])/giu, "$1");
    // 2. Supprime les répétitions consécutives de mots uniques (ex: "ajoute ajoute" -> "ajoute", "exercices exercices" -> "exercices", "غدا غدا" -> "غدا")
    s = s.replace(/([\p{L}\p{N}]+)(?:\s+\1)+(?=\s|$|[.,!?])/giu, "$1");
  }
  return s.replace(/\s{2,}/g, " ").trim();
}

export function mergeTranscripts(base, addition) {
  base = (base || "").trim();
  addition = (addition || "").trim();
  if (!base) return addition;
  if (!addition) return base;

  // Si l'addition est déjà contenue à la fin de base
  if (base.toLowerCase().endsWith(addition.toLowerCase())) {
    return base;
  }
  // Si base est le préfixe de addition
  if (addition.toLowerCase().startsWith(base.toLowerCase())) {
    return addition;
  }

  const baseWords = base.split(/\s+/);
  const addWords = addition.split(/\s+/);

  let maxOverlap = 0;
  const maxCheck = Math.min(baseWords.length, addWords.length, 25);
  for (let len = 1; len <= maxCheck; len++) {
    const baseSlice = baseWords.slice(baseWords.length - len).join(" ").toLowerCase();
    const addSlice = addWords.slice(0, len).join(" ").toLowerCase();
    if (baseSlice === addSlice) {
      maxOverlap = len;
    }
  }

  if (maxOverlap > 0) {
    const nonOverlappingAdd = addWords.slice(maxOverlap).join(" ");
    return nonOverlappingAdd ? `${base} ${nonOverlappingAdd}` : base;
  }

  return `${base} ${addition}`;
}

export class VoiceTranscriber {
  constructor(options = {}) {
    this.lang = options.lang || "ar-TN";
    this.onUpdate = options.onUpdate || (() => {});
    this.onStateChange = options.onStateChange || (() => {});
    this.isRecording = false;
    this.recognition = null;
    this.restartTimer = null;
    this.previousSessionText = "";
    this.currentSessionText = "";
  }

  start(initialText = "") {
    this.stop();
    this.isRecording = true;
    this.previousSessionText = cleanDuplicateWords((initialText || "").trim());
    this.currentSessionText = "";
    this._startInstance();
    this.onStateChange(true);
    this._publish();
  }

  stop() {
    this.isRecording = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.recognition) {
      try {
        this.recognition.onstart = null;
        this.recognition.onresult = null;
        this.recognition.onerror = null;
        this.recognition.onend = null;
        this.recognition.stop();
      } catch (e) {}
      this.recognition = null;
    }
    if (this.currentSessionText) {
      this.previousSessionText = mergeTranscripts(this.previousSessionText, this.currentSessionText);
      this.currentSessionText = "";
    }
    this.previousSessionText = cleanDuplicateWords(this.previousSessionText);
    this.onStateChange(false);
    this._publish();
  }

  _startInstance() {
    if (!this.isRecording) return;
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    try {
      const rec = new SpeechRecognition();
      rec.lang = this.lang;
      rec.continuous = true;
      rec.interimResults = true;

      rec.onstart = () => {
        if (this.isRecording) {
          this.onStateChange(true);
        }
      };

      rec.onresult = (event) => {
        if (!this.isRecording) return;

        let finalStr = "";
        let lastFinalIndex = -1;

        for (let i = 0; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            finalStr += (finalStr ? " " : "") + event.results[i][0].transcript.trim();
            lastFinalIndex = i;
          }
        }

        let interimStr = "";
        for (let i = lastFinalIndex + 1; i < event.results.length; i++) {
          interimStr += (interimStr ? " " : "") + event.results[i][0].transcript.trim();
        }

        if (finalStr && interimStr) {
          this.currentSessionText = `${finalStr} ${interimStr}`.trim();
        } else {
          this.currentSessionText = (finalStr || interimStr).trim();
        }

        this._publish();
      };

      rec.onerror = (event) => {
        console.warn("Speech recognition notice:", event.error);
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          this.stop();
        }
      };

      rec.onend = () => {
        if (!this.isRecording) return;

        if (this.currentSessionText) {
          this.previousSessionText = mergeTranscripts(this.previousSessionText, this.currentSessionText);
          this.currentSessionText = "";
          this._publish();
        }

        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (this.isRecording) {
            this._startInstance();
          }
        }, 150);
      };

      this.recognition = rec;
      rec.start();
    } catch (err) {
      console.warn("Speech recognition start retry:", err);
      if (this.restartTimer) clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        if (this.isRecording) this._startInstance();
      }, 300);
    }
  }

  _publish() {
    const full = this.currentSessionText
      ? mergeTranscripts(this.previousSessionText, this.currentSessionText)
      : this.previousSessionText;
    const cleaned = cleanDuplicateWords(full);
    this.onUpdate(cleaned);
  }
}

let aiVoiceTranscriber = null;

export function toggleAiSpeechRecording() {
  if (isAiSpeechRecording) {
    stopAiSpeechRecording();
  } else {
    startAiSpeechRecording();
  }
}

export function stopAiSpeechRecording(autoExecute = false) {
  if (aiVoiceTranscriber) {
    aiVoiceTranscriber.stop();
  }
  isAiSpeechRecording = false;
  updateMicUiState(false);
  const st = document.getElementById("aiMicStatusText");
  if (st) {
    st.innerHTML = autoExecute ? "✅ <b>Dictée terminée !</b> Exécution de votre commande..." : "✅ <b>Dictée terminée !</b> Cliquez sur <b>'✨ Exécuter'</b>.";
    st.style.color = "#059669";
  }
  if (autoExecute) {
    setTimeout(() => {
      executeAiCommand();
    }, 200);
  }
}

export function startAiSpeechRecording() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    alert("La reconnaissance vocale n'est pas supportée par votre navigateur actuel. Vous pouvez saisir votre commande au clavier.");
    return;
  }

  const transcriptInput = document.getElementById("aiTranscriptInput");
  const initialText = transcriptInput ? transcriptInput.value.trim() : "";

  if (!aiVoiceTranscriber) {
    aiVoiceTranscriber = new VoiceTranscriber({
      lang: selectedAiSpeechLang,
      onUpdate: (fullText) => {
        const inp = document.getElementById("aiTranscriptInput");
        if (inp) {
          inp.value = fullText;
        }
      },
      onStateChange: (recording) => {
        isAiSpeechRecording = recording;
        updateMicUiState(recording);
        const statusText = document.getElementById("aiMicStatusText");
        if (statusText && recording) {
          const langNames = {
            "ar-TN": "🇹🇳 Tounsi (Derja)",
            "fr-FR": "🇫🇷 Français",
            "ar-SA": "🇸🇦 Arabe",
            "en-US": "🇬🇧 Anglais",
          };
          statusText.innerHTML = `🔴 <b>Écoute active (${langNames[selectedAiSpeechLang] || "Tounsi"})...</b><br><span style="font-size:11.5px; opacity:0.9;">Parlez à votre rythme. Cliquez sur <b>⏹️ Terminer</b> quand vous avez fini.</span>`;
          statusText.style.color = "#0284c7";
        }
      }
    });
  }

  aiVoiceTranscriber.lang = selectedAiSpeechLang;
  aiVoiceTranscriber.start(initialText);
}

export async function executeAiCommand() {
  if (state.isReadOnly) return alert("Accès en lecture seule.");
  stopAiSpeechRecording();

  const input = document.getElementById("aiTranscriptInput");
  const rawText = input ? input.value.trim() : "";
  const text = cleanDuplicateWords(rawText);
  if (input) input.value = text;

  if (!text) {
    alert("Veuillez d'abord dicter ou saisir une instruction.");
    return;
  }

  // Orchestration par le moteur JARVIS Suprême (Function Calling, Emploi du temps, Devoirs, Tuteur, Admin)
  await executeJarvisCommand(text);
}

// Global Window Bindings
window.setApiKey = openAiSettingsModal;
window.getAiModelName = getAiModelName;
window.openAiSettingsModal = openAiSettingsModal;
window.onAiModelChange = onAiModelChange;
window.handleSaveAiSettings = handleSaveAiSettings;
window.testAiModelConnection = testAiModelConnection;
window.setAiDictationLang = setAiDictationLang;
window.voiceInput = voiceInput;
window.closeAiModal = closeAiModal;
window.useAiExample = useAiExample;
window.toggleAiSpeechRecording = toggleAiSpeechRecording;
window.startAiSpeechRecording = startAiSpeechRecording;
window.stopAiSpeechRecording = stopAiSpeechRecording;
window.executeAiCommand = executeAiCommand;
window.handleImageUpload = handleImageUpload;

export { handleImageUpload };


