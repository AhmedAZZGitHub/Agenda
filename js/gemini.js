// js/gemini.js
// Accès unique à Google Gemini : clé, choix du modèle, appel, erreurs. Utilisé par le tuteur, la dictée, JARVIS et le scanner.

import { escapeHtml } from "./state.js?v=21.5";

/** Modèles proposés, du préféré au plus léger. À mettre à jour ici seulement (https://ai.google.dev/gemini-api/docs/models). */
export const GEMINI_MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"];
export const DEFAULT_GEMINI_MODEL = GEMINI_MODELS[0];

/** Anciennes générations (1.x, 2.x) : retirées ou redirigées par Google. */
const isRetired = (name) => /^gemini-(1|2)\./.test(name);

export function getAiApiKey() {
  return (localStorage.getItem("gemini_api_key") || localStorage.getItem("custom_gemini_api_key") || "").trim();
}

export function getAiModelName() {
  const saved = (localStorage.getItem("gemini_model_name") || "").trim();
  return !saved || isRetired(saved) ? DEFAULT_GEMINI_MODEL : saved;
}

export class GeminiError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind; // "key" | "quota" | "network" | "blocked" | "other"
  }
}

function toGeminiError(status, detail) {
  if (status === 401 || status === 403 || (status === 400 && /api[ _]key/i.test(detail))) {
    return new GeminiError("La clé Gemini est refusée par Google. Vérifiez-la dans « Configuration IA ».", "key");
  }
  if (status === 429) return new GeminiError("La limite d'utilisation de votre clé Gemini est atteinte. Réessayez plus tard.", "quota");
  if (status === 404) return new GeminiError("Ce modèle Gemini n'existe pas ou n'est plus disponible. Choisissez-en un autre dans « Configuration IA ».", "other");
  if (status >= 500) return new GeminiError("Gemini est momentanément indisponible. Réessayez dans quelques minutes.", "network");
  return new GeminiError(`Gemini a refusé la demande (${status}) : ${detail}`, "other");
}

async function callModel(model, body, apiKey, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = toGeminiError(res.status, data.error?.message || "");
      error.status = res.status;
      throw error;
    }
    return data;
  } catch (e) {
    if (e instanceof GeminiError) throw e;
    if (e.name === "AbortError") throw new GeminiError("Gemini met trop de temps à répondre. Réessayez.", "network");
    throw new GeminiError("Connexion à Gemini impossible. Vérifiez votre accès à Internet.", "network");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Envoie une demande à Gemini et renvoie { text, calls, model }.
 * Essaie un autre modèle seulement si le premier est absent, saturé ou en panne. Ne modifie jamais le choix de l'utilisateur.
 */
export async function askGemini({ system, contents, tools, json = false, temperature, model, fallback = true, apiKey = getAiApiKey(), timeoutMs = 90000 }) {
  if (!apiKey) throw new GeminiError("Aucune clé Gemini enregistrée.", "key");

  const first = model || getAiModelName();
  const candidates = fallback ? [first, ...GEMINI_MODELS.filter((m) => m !== first)] : [first];
  let lastError = null;

  for (const name of candidates) {
    const generationConfig = {};
    if (temperature !== undefined) generationConfig.temperature = temperature;
    if (json) generationConfig.responseMimeType = "application/json";
    // Réflexion courte : réponses plus rapides. Pas de maxOutputTokens : la réflexion y est comptée et coupait les réponses.
    if (/^gemini-3/.test(name)) generationConfig.thinkingConfig = { thinkingLevel: "low" };

    const body = { contents, generationConfig };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (tools?.length) body.tools = [{ functionDeclarations: tools }];

    try {
      let data;
      try {
        data = await callModel(name, body, apiKey, timeoutMs);
      } catch (e) {
        // Modèle qui n'accepte pas ce réglage de réflexion : même demande sans lui
        if (e.status !== 400 || !generationConfig.thinkingConfig || !/thinking/i.test(e.message)) throw e;
        delete generationConfig.thinkingConfig;
        data = await callModel(name, body, apiKey, timeoutMs);
      }
      const candidate = data.candidates?.[0];
      const parts = candidate?.content?.parts || [];
      const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join("").trim();
      const calls = parts.filter((p) => p.functionCall).map((p) => p.functionCall);
      if (!text && !calls.length) {
        const reason = data.promptFeedback?.blockReason || candidate?.finishReason;
        throw new GeminiError(
          reason && reason !== "STOP" ? `Gemini n'a pas répondu à cette demande (${reason}). Reformulez-la.` : "Gemini a renvoyé une réponse vide. Réessayez.",
          "blocked"
        );
      }
      return { text, calls, model: name };
    } catch (e) {
      lastError = e;
      const tryNext = e.status === 404 || e.status === 429 || e.status >= 500;
      if (!tryNext) throw e;
      console.warn(`Gemini : ${name} indisponible (${e.status})`);
    }
  }
  throw lastError;
}

/** Réduit une photo (1 800 px, JPEG) pour qu'elle passe la limite de taille et parte plus vite. Renvoie { mimeType, data }. */
export async function prepareImage(file) {
  const readAsBase64 = (blob) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("Lecture de la photo impossible."));
      reader.readAsDataURL(blob);
    });
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    return { mimeType: "image/jpeg", data: await readAsBase64(blob) };
  } catch (e) {
    // Format non lisible par le navigateur (HEIC par exemple) : envoi tel quel
    return { mimeType: file.type || "image/jpeg", data: await readAsBase64(file) };
  }
}

// ---------- Mise en forme des réponses (Markdown simple + formules) ----------
const KATEX = "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/";
let katexLoading = null;

/** Charge KaTeX une seule fois. Sans réseau, les formules restent lisibles en texte. */
export function loadKatex() {
  if (window.katex) return Promise.resolve();
  katexLoading ??= new Promise((resolve) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = KATEX + "katex.min.css";
    const script = document.createElement("script");
    script.src = KATEX + "katex.min.js";
    script.onload = resolve;
    script.onerror = () => {
      katexLoading = null;
      resolve();
    };
    document.head.append(css, script);
    setTimeout(resolve, 6000);
  });
  return katexLoading;
}

function renderFormula(tex, display) {
  if (window.katex) {
    try {
      return window.katex.renderToString(tex.trim(), { displayMode: display, throwOnError: false });
    } catch (e) {}
  }
  return `<code>${escapeHtml(tex.trim())}</code>`;
}

export function formatAiText(source) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;

  let text = String(source || "")
    .replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => keep(`<pre><code>${escapeHtml(code.trim())}</code></pre>`))
    .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${escapeHtml(code)}</code>`))
    .replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (_, a, b) => keep(renderFormula(a ?? b, true)))
    .replace(/\\\((.+?)\\\)|\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/g, (_, a, b) => keep(renderFormula(a ?? b, false)));

  const inline = (s) =>
    escapeHtml(s)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, "$1<i>$2</i>");

  const html = [];
  let list = null;
  const closeList = () => {
    if (list) html.push(`</${list}>`);
    list = null;
  };
  for (const line of text.split("\n")) {
    const heading = line.match(/^\s*#{1,6}\s+(.*)/);
    const bullet = line.match(/^\s*[-*•]\s+(.*)/);
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)/);
    if (bullet || numbered) {
      const tag = bullet ? "ul" : "ol";
      if (list !== tag) {
        closeList();
        html.push(tag === "ol" ? `<ol start="${numbered[1]}" style="margin:4px 0 4px 20px;padding:0;">` : '<ul style="margin:4px 0 4px 18px;padding:0;">');
        list = tag;
      }
      html.push(`<li>${inline(bullet ? bullet[1] : numbered[2])}</li>`);
      continue;
    }
    if (!line.trim()) {
      closeList();
      html.push("<br>");
      continue;
    }
    closeList();
    if (heading) html.push(`<div style="font-weight:800;margin-top:6px;">${inline(heading[1])}</div>`);
    else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) html.push("<hr>");
    else html.push(`<div>${inline(line)}</div>`);
  }
  closeList();
  return html.join("").replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
}
