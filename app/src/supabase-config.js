// Supabase client for Lóvabou.
//
// The URL and the publishable key are public by design: they identify the
// project, and what each user can read or write is enforced by the Row Level
// Security policies in supabase/schema.sql. Never put a service_role key here.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

export const SUPABASE_URL = "https://auliafxypwfyenltzhfh.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_pkxHO4-zzNsDWGP7om7mpQ_i0c0nn8h";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true, // picks up the token from the magic link
  },
});
