// Persistence for Lóvabou, online-only, backed by Supabase.
//
// Same public API as the old kv-plugin store, so app.js keeps calling it the
// same way. Differences: every call needs a signed-in user and a connection,
// and write failures are thrown so the UI can say so instead of losing data.
//
// Tables: see supabase/schema-v2.sql (projects, user_settings).

import { supabase } from "./supabase-config.js";

// Largest project document we will send. Postgres can store more, but a
// project this big is almost always a runaway generation, and it makes every
// save slow. The app should warn before it reaches this.
const MAX_PROJECT_BYTES = 8 * 1024 * 1024;

const SESSION_KEY = "lovabou-session"; // which project was open (per browser)

let cachedUserId = null;

async function userId() {
  if (cachedUserId) return cachedUserId;
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error("Entre na sua conta para continuar.");
  cachedUserId = data.user.id;
  return cachedUserId;
}

// Forget the cached id when the user changes (sign-out or another account).
export function resetUserCache() {
  cachedUserId = null;
  settingsCache = null;
}

const bytesOf = (obj) => new Blob([JSON.stringify(obj)]).size;

// ── projects ─────────────────────────────────────────────────────────────

export async function listProjects() {
  const { data, error } = await supabase
    .from("projects")
    .select("id,title,kind,prompt,code_bytes,updated_at")
    .order("updated_at", { ascending: false });
  if (error) throw new Error("Não foi possível carregar seus projetos: " + error.message);
  return data.map((row) => ({
    id: row.id,
    title: row.title,
    kind: row.kind,
    prompt: row.prompt,
    codeBytes: row.code_bytes,
    updatedAt: Date.parse(row.updated_at) || 0,
  }));
}

export async function getProject(id) {
  const { data, error } = await supabase
    .from("projects")
    .select("data")
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error("Não foi possível abrir o projeto: " + error.message);
  return data ? data.data : null;
}

export async function putProject(project) {
  const size = bytesOf(project);
  if (size > MAX_PROJECT_BYTES) {
    throw new Error("Este projeto ficou grande demais para salvar. Reduza o código ou separe em outro projeto.");
  }
  const uid = await userId();
  const code = typeof project.code === "string" ? project.code : "";
  const { error } = await supabase.from("projects").upsert(
    {
      user_id: uid,
      id: project.id,
      title: project.title || "Sem título",
      kind: project.kind || "app",
      prompt: (project.prompt || "").slice(0, 2000),
      code_bytes: new Blob([code]).size,
      data: project,
    },
    { onConflict: "user_id,id" }
  );
  if (error) throw new Error("Não foi possível salvar o projeto: " + error.message);
}

export async function removeProject(id) {
  const { error } = await supabase.from("projects").delete().eq("id", id);
  if (error) throw new Error("Não foi possível excluir o projeto: " + error.message);
}

// ── app data: the preview's simulated localStorage, per project ─────────

export async function getAppData(id) {
  try {
    const { data, error } = await supabase
      .from("projects")
      .select("app_data")
      .eq("id", id)
      .maybeSingle();
    if (error || !data) return {};
    return data.app_data && typeof data.app_data === "object" ? data.app_data : {};
  } catch (e) {
    return {};
  }
}

// Returns true when the write landed. Reports instead of throwing, as before.
export async function setAppData(id, data) {
  try {
    const { error } = await supabase
      .from("projects")
      .update({ app_data: data && typeof data === "object" ? data : {} })
      .eq("id", id);
    if (error) throw error;
    return true;
  } catch (e) {
    console.warn("app data save failed", e);
    return false;
  }
}

export async function removeAppData(id) {
  // The row is deleted together with the project; nothing else to clean up.
  // Kept for API compatibility with the old store.
  await setAppData(id, {});
}

// ── settings: one jsonb object per user, cached in memory ───────────────
// Writes are serialized through one promise chain, so two quick setSetting
// calls cannot overwrite each other with a stale copy.

let settingsCache = null;
let settingsChain = Promise.resolve();

async function loadSettings() {
  if (settingsCache) return settingsCache;
  const uid = await userId();
  const { data, error } = await supabase
    .from("user_settings")
    .select("prefs")
    .eq("user_id", uid)
    .maybeSingle();
  if (error) throw new Error("Não foi possível carregar suas preferências: " + error.message);
  settingsCache = data && data.prefs ? data.prefs : {};
  return settingsCache;
}

export async function getSetting(key, fallback) {
  try {
    const prefs = await loadSettings();
    return prefs[key] === undefined ? fallback : prefs[key];
  } catch (e) {
    return fallback;
  }
}

export function setSetting(key, value) {
  settingsChain = settingsChain.then(async () => {
    try {
      const prefs = { ...(await loadSettings()), [key]: value };
      const uid = await userId();
      const { error } = await supabase
        .from("user_settings")
        .upsert({ user_id: uid, prefs }, { onConflict: "user_id" });
      if (error) throw error;
      settingsCache = prefs;
    } catch (e) {
      console.warn("setting save failed", e);
    }
  });
  return settingsChain;
}

// ── session pointer: which project was open, per browser (not synced) ───

export async function saveSession(project) {
  try { localStorage.setItem(SESSION_KEY, JSON.stringify({ id: project.id, at: Date.now() })); } catch (e) {}
}

export async function loadSessionId() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
    return s && s.id;
  } catch (e) {
    return null;
  }
}

export async function clearSession() {
  try { localStorage.removeItem(SESSION_KEY); } catch (e) {}
}

// Kept for API compatibility. Storage is server-side now, so there is no
// local quota to report.
export async function estimateUsage() {
  return null;
}
