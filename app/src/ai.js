// AI router for Lóvabou. Same interface as before (start / stop / isReady /
// isGenerating), so the rest of the app does not change.
//
// Two providers:
//   "perchance"  — root.generateText, only exists inside Perchance.
//   "openrouter" — free models through OpenRouter, with the user's own key.
//                  Works on any host. Default outside Perchance.
//
// Set with configure() at boot and whenever the user changes settings.

import * as openrouter from "./providers/openrouter.js";

let config = {
  provider: "openrouter",
  openrouterKey: "",
  openrouterModels: openrouter.DEFAULT_FREE_MODELS,
};

let activeHandle = null;
let activeWatchdog = null;
let generating = false;

// Perchance: a stream can die silently. No text for this long means the call
// is gone; stop it and send the same request once more.
const PERCHANCE_STALL_MS = 90000;
const PERCHANCE_MAX_RETRIES = 1;

export function configure(next) {
  config = { ...config, ...next };
}

export function getConfig() {
  return { ...config };
}

/** True when the Perchance engine can be called from this page. */
export function perchanceAvailable() {
  return typeof root !== "undefined" && !!root && typeof root.generateText === "function";
}

export function isReady() {
  if (config.provider === "perchance") return perchanceAvailable();
  return openrouter.isConfigured(config.openrouterKey);
}

/** Why isReady() is false, in words the user can act on. */
export function notReadyReason() {
  if (config.provider === "perchance") {
    return "O motor do Perchance só funciona dentro do Perchance. Escolha OpenRouter nas configurações de IA.";
  }
  return "Falta a chave da OpenRouter. Abra as configurações de IA e cole sua chave.";
}

export function isGenerating() {
  return generating;
}

export function stop() {
  const h = activeHandle;
  activeHandle = null;
  generating = false;
  clearWatchdog();
  if (h && typeof h.stop === "function") {
    try { h.stop(); } catch (e) {}
  }
}

function clearWatchdog() {
  if (activeWatchdog) { clearTimeout(activeWatchdog); activeWatchdog = null; }
}

/**
 * start({ instruction, options, onStart, onChunk, onFinish, onError })
 * Returns a handle: { stop() }
 */
export function start({ instruction, options = {}, onStart, onChunk, onFinish, onError }) {
  stop();
  if (!isReady()) {
    queueMicrotask(() => onError && onError(new Error(notReadyReason())));
    return { stop() {} };
  }
  generating = true;

  const handle =
    config.provider === "openrouter"
      ? startOpenRouter({ instruction, options, onStart, onChunk, onFinish, onError })
      : startPerchance({ instruction, options, onStart, onChunk, onFinish, onError });

  activeHandle = handle;
  return handle;
}

function startOpenRouter({ instruction, options, onStart, onChunk, onFinish, onError }) {
  let finished = false;
  const once = (fn) => (arg) => {
    if (finished) return;
    finished = true;
    generating = false;
    activeHandle = null;
    if (fn) fn(arg);
  };
  return openrouter.start({
    apiKey: config.openrouterKey,
    models: config.openrouterModels,
    instruction,
    options,
    onStart,
    onChunk,
    onFinish: once(onFinish),
    onError: once(onError),
  });
}

function startPerchance({ instruction, options, onStart, onChunk, onFinish, onError }) {
  let attempt = 0;
  let finished = false;
  let promise = null;

  const finish = (why, arg) => {
    if (finished) return;
    finished = true;
    clearWatchdog();
    generating = false;
    activeHandle = null;
    if (why === "ok") { if (onFinish) onFinish(arg); return; }
    if (onError) {
      onError(why === "error" && arg && arg.message
        ? arg
        : new Error("O modelo parou de responder no meio da geração. Tente de novo."));
    }
  };

  const arm = () => {
    clearWatchdog();
    activeWatchdog = setTimeout(() => {
      activeWatchdog = null;
      if (finished) return;
      if (attempt < PERCHANCE_MAX_RETRIES) { attempt += 1; begin(); }
      else finish("stalled");
    }, PERCHANCE_STALL_MS);
  };

  const begin = () => {
    promise = root.generateText({
      ...options,
      instruction,
      onStart: (d) => { arm(); if (onStart) onStart(d); },
      onChunk: (d) => { arm(); if (onChunk) onChunk(d); },
      onFinish: (d) => finish("ok", d),
    });
    if (promise && typeof promise.catch === "function") {
      promise.catch((e) => finish("error", e));
    }
  };

  arm();
  begin();

  return {
    stop: () => {
      finished = true;
      clearWatchdog();
      try { promise && promise.stop && promise.stop(); } catch (e) {}
    },
  };
}
