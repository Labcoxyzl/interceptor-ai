import "server-only";

import { getSupabaseAdminClient } from "@/app/api/_lib/supabase-server";

const PURGE_TARGETS = [
  { table: "live_call_events", column: "created_at" },
  { table: "active_call_sessions", column: "updated_at" },
  { table: "caregiver_alert_deliveries", column: "delivered_at" },
] as const;

export async function purgeExpiredSensitiveData(cutoff: Date) {
  const client = getSupabaseAdminClient();
  const cutoffIso = cutoff.toISOString();

  for (const target of PURGE_TARGETS) {
    const { error } = await client
      .from(target.table)
      .delete()
      .lt(target.column, cutoffIso);

    if (error) {
      throw new Error(`Failed to purge expired ${target.table}: ${error.message}`);
    }
  }
}
