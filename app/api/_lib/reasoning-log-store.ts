import "server-only";

import { getSupabaseAdminClient } from "@/app/api/_lib/supabase-server";

const LIVE_EVENTS_TABLE = "live_call_events";

type LiveCallEventRow = {
  id: string;
  session_id: string;
  conversation_id: string | null;
  event_type: string;
  speaker: string | null;
  text: string | null;
  signals: unknown;
  risk_delta: number;
  provider_event: unknown;
  provider_event_at: string | null;
  created_at: string;
};

export type ReasoningLogEntry = {
  id: string;
  sessionId: string;
  conversationId: string | null;
  eventType: string;
  speaker: string | null;
  text: string | null;
  signals: unknown[];
  riskDelta: number;
  providerEvent: unknown;
  providerEventAt: string | null;
  createdAt: string;
};

const REASONING_EVENT_TYPES = [
  "risk.updated",
  "decision.updated",
  "transcript.turn",
  "post_call_transcript",
];

export async function listReasoningEvents(input?: {
  sessionId?: string | null;
  limit?: number;
}): Promise<ReasoningLogEntry[]> {
  const limit = input?.limit ?? 200;
  let query = getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(Math.max(limit * 3, limit));

  if (input?.sessionId) {
    query = query.eq("session_id", input.sessionId);
  }

  const { data, error } = await query;

  if (error) {
    throw new Error(`Failed to list reasoning events: ${error.message}`);
  }

  return ((data ?? []) as LiveCallEventRow[])
    .filter((row) => REASONING_EVENT_TYPES.includes(row.event_type))
    .slice(0, limit)
    .map(mapReasoningRow);
}

function mapReasoningRow(row: LiveCallEventRow): ReasoningLogEntry {
  return {
    id: row.id,
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    eventType: row.event_type,
    speaker: row.speaker,
    text: row.text,
    signals: Array.isArray(row.signals) ? row.signals : [],
    riskDelta: row.risk_delta,
    providerEvent: row.provider_event,
    providerEventAt: row.provider_event_at,
    createdAt: row.created_at,
  };
}
