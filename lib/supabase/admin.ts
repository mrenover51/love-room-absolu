import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAdminEnv } from "@/lib/env";

let cached: {url:string;key:string;client:SupabaseClient} | undefined;
export function createAdminClient() {
  const env = requireSupabaseAdminEnv();
  if(cached?.url===env.url && cached.key===env.key) return cached.client;
  const client=createClient(env.url, env.key, { auth: { persistSession: false, autoRefreshToken: false } });
  cached={url:env.url,key:env.key,client};
  return client;
}
