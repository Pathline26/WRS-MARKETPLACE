
// public/secure-auth.js
// Supabase frontend auth starter.
// Add <script type="module" src="/secure-auth.js"></script> after adding Supabase URL/key.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = window.WRS_SUPABASE_URL;
const SUPABASE_ANON_KEY = window.WRS_SUPABASE_ANON_KEY;

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  localStorage.setItem("wrs_supabase_token", data.session.access_token);
  return data;
}

export async function signOut() {
  await supabase.auth.signOut();
  localStorage.removeItem("wrs_supabase_token");
}

export async function getSessionToken() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.access_token || localStorage.getItem("wrs_supabase_token") || "";
}
