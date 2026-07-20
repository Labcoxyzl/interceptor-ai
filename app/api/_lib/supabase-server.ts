import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Server-only Supabase admin client.
 *
 * Uses the service role key, which bypasses Row Level Security and must never
 * reach the browser. The `server-only` import above causes a build-time error
 * if this module is ever imported from a client component. Env vars without a
 * `NEXT_PUBLIC_` prefix are likewise never bundled into client code.
 */

let cachedClient: SupabaseClient | null = null;

export function getSupabaseAdminClient(
  env: NodeJS.ProcessEnv = process.env,
): SupabaseClient {
  if (cachedClient) {
    return cachedClient;
  }

  const url = env.SUPABASE_URL?.trim();
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!url || !serviceRoleKey) {
    throw new Error(
      "Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.",
    );
  }

  cachedClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return cachedClient;
}

/** Test-only hook to reset the memoized client between cases. */
export function resetSupabaseAdminClientForTests() {
  cachedClient = null;
}
