// Login for Lóvabou, by e-mail magic link (open sign-up: the first sign-in
// creates the account). Nothing here touches the editor; app.js only asks
// for the current user and reacts to changes.

import { supabase } from "./supabase-config.js";

/** Current user object, or null when signed out. */
export async function currentUser() {
  const { data, error } = await supabase.auth.getUser();
  if (error) return null; // no session yet is normal, not an error to show
  return data.user || null;
}

/**
 * Sends the magic link. Returns { ok, error }.
 * `redirectTo` must be listed under Authentication → URL Configuration in
 * the Supabase dashboard, or Supabase will fall back to the Site URL.
 */
export async function signInWithEmail(email, redirectTo = window.location.origin + window.location.pathname) {
  const clean = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
    return { ok: false, error: "Digite um e-mail válido." };
  }
  const { error } = await supabase.auth.signInWithOtp({
    email: clean,
    options: {
      emailRedirectTo: redirectTo,
      shouldCreateUser: true, // open sign-up
    },
  });
  if (error) {
    // Free-tier e-mail limits show up here; the message is shown as is.
    return { ok: false, error: translateError(error.message) };
  }
  return { ok: true };
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  return { ok: !error, error: error ? translateError(error.message) : null };
}

/**
 * Calls onChange(user|null) on every auth change, including the first
 * session restored from storage and the return from a magic link.
 * Returns an unsubscribe function.
 */
export function onAuthChange(onChange) {
  const { data } = supabase.auth.onAuthStateChange((_event, session) => {
    onChange(session ? session.user : null);
  });
  return () => data.subscription.unsubscribe();
}

function translateError(msg) {
  const m = String(msg || "");
  if (/rate limit|too many|for security purposes/i.test(m)) {
    return "Muitas tentativas de e-mail. Aguarde alguns minutos e tente de novo.";
  }
  if (/invalid.*email/i.test(m)) return "E-mail inválido.";
  return "Não foi possível enviar o link de acesso: " + m;
}
