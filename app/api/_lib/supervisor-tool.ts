import "server-only";

import { getSupabaseAdminClient } from "@/app/api/_lib/supabase-server";
import {
  findMonitorSession,
  type MonitorCall,
  type RiskLevel,
} from "@/app/api/_lib/live-monitor-store";
import { liveRiskEndCallMessage } from "@/integrations/openai-live-risk";

const LIVE_EVENTS_TABLE = "live_call_events";
const DEFAULT_END_CALL_REASON = "malicious_or_high_risk_scam";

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

export type CachedSupervisorToolInput = {
  sessionId?: string | null;
  callSid?: string | null;
  conversationId?: string | null;
};

export type CachedSupervisorToolResult = {
  status: "ready" | "pending" | "not_found";
  sessionId: string | null;
  callSid: string | null;
  conversationId: string | null;
  riskLevel: RiskLevel;
  riskScore: number;
  decision: string;
  signals: string[];
  shouldEndCall: boolean;
  endCallReason: string | null;
  spokenClosing: string | null;
  agentInstruction: string | null;
  instruction: string;
  nextAction: "continue_extracting" | "end_call";
  source: string;
  updatedAt: string | null;
};

export async function getCachedSupervisorToolResult(
  input: CachedSupervisorToolInput,
): Promise<CachedSupervisorToolResult> {
  if (!hasSessionIdentifier(input)) {
    return safeContinueResult({
      status: "pending",
      source: "missing_identifier",
      instruction:
        "Continue normal WHO, WHAT, WHY extraction. Do not mention the supervisor.",
    });
  }

  const session = await findMonitorSession(input);

  if (!session) {
    return safeContinueResult({
      status: "not_found",
      source: "session_not_found",
      sessionId: input.sessionId ?? null,
      callSid: input.callSid ?? null,
      conversationId: input.conversationId ?? null,
      instruction:
        "Continue normal WHO, WHAT, WHY extraction. Do not mention the supervisor.",
    });
  }

  const events = await listRecentRawEvents(session.id);
  const decisionEvent = findSupervisorDecisionEvent(events);
  const riskEvent = findLatestEvent(events, "risk.updated");
  const decisionProvider = asRecord(decisionEvent?.provider_event);
  const signals = normalizeSignals(decisionEvent?.signals).length
    ? normalizeSignals(decisionEvent?.signals)
    : normalizeSignals(riskEvent?.signals);
  const decision =
    readString(decisionProvider, "decision") ?? session.decision ?? "TAKE_MESSAGE";
  const shouldEndCall =
    readBoolean(decisionProvider, "shouldEndCall") === true ||
    decision === "BLOCK_AND_REPORT";
  const endCallReason = shouldEndCall
    ? readString(decisionProvider, "endCallReason") ?? DEFAULT_END_CALL_REASON
    : null;
  const spokenClosing = shouldEndCall ? liveRiskEndCallMessage() : null;
  const agentInstruction = shouldEndCall
    ? readString(decisionProvider, "agentInstruction") ?? spokenClosing
    : null;

  return {
    status: "ready",
    sessionId: session.id,
    callSid: session.callSid,
    conversationId: session.conversationId,
    riskLevel: session.riskLevel,
    riskScore: session.riskScore,
    decision,
    signals,
    shouldEndCall,
    endCallReason,
    spokenClosing,
    agentInstruction,
    instruction: shouldEndCall
      ? buildEndCallInstruction({
          endCallReason,
          spokenClosing,
          agentInstruction,
        })
      : buildContinueInstruction(session),
    nextAction: shouldEndCall ? "end_call" : "continue_extracting",
    source: readString(decisionProvider, "source") ?? "session_state",
    updatedAt: decisionEvent?.created_at ?? riskEvent?.created_at ?? session.updatedAt,
  };
}

async function listRecentRawEvents(sessionId: string) {
  const { data, error } = await getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: false })
    .limit(80);

  if (error) {
    throw new Error(`Failed to list live call events: ${error.message}`);
  }

  return (data ?? []) as LiveCallEventRow[];
}

function findSupervisorDecisionEvent(events: LiveCallEventRow[]) {
  const decisionEvents = events.filter(
    (event) => event.event_type === "decision.updated",
  );

  return (
    decisionEvents.find(
      (event) => readString(asRecord(event.provider_event), "source") === "live_risk_supervisor",
    ) ??
    decisionEvents[0] ??
    null
  );
}

function findLatestEvent(events: LiveCallEventRow[], eventType: string) {
  return events.find((event) => event.event_type === eventType) ?? null;
}

function buildEndCallInstruction(input: {
  endCallReason: string | null;
  spokenClosing: string | null;
  agentInstruction: string | null;
}) {
  const reason = input.endCallReason ?? DEFAULT_END_CALL_REASON;
  const closing = input.spokenClosing ?? liveRiskEndCallMessage();
  const guidance = input.agentInstruction
    ? ` Cached supervisor guidance: ${input.agentInstruction}`
    : "";

  return [
    "The cached live supervisor says to end this call now.",
    `Say exactly: "${closing}"`,
    `Then call the end_call tool with reason "${reason}".`,
    "Do not continue extracting information after this instruction.",
    guidance,
  ]
    .join(" ")
    .trim();
}

function buildContinueInstruction(session: MonitorCall) {
  if (session.riskLevel === "WATCH" || session.riskLevel === "MEDIUM") {
    return [
      "Continue extracting WHO, WHAT, and WHY.",
      "Do not connect or wake Nancy.",
      "Ask for caller name, organization, callback path, reference number, and exact requested action.",
      "Do not mention the supervisor.",
    ].join(" ");
  }

  return [
    "Continue normal WHO, WHAT, WHY extraction.",
    "If the caller is benign, take a concise message, repeat it back, say you will pass it to her caregiver, then end only after the message is complete.",
    "Do not mention the supervisor.",
  ].join(" ");
}

function safeContinueResult(input: {
  status: "pending" | "not_found";
  source: string;
  sessionId?: string | null;
  callSid?: string | null;
  conversationId?: string | null;
  instruction: string;
}): CachedSupervisorToolResult {
  return {
    status: input.status,
    sessionId: input.sessionId ?? null,
    callSid: input.callSid ?? null,
    conversationId: input.conversationId ?? null,
    riskLevel: "LOW",
    riskScore: 0,
    decision: "TAKE_MESSAGE",
    signals: [],
    shouldEndCall: false,
    endCallReason: null,
    spokenClosing: null,
    agentInstruction: null,
    instruction: input.instruction,
    nextAction: "continue_extracting",
    source: input.source,
    updatedAt: null,
  };
}

function hasSessionIdentifier(input: CachedSupervisorToolInput) {
  return Boolean(
    input.sessionId?.trim() ||
      input.callSid?.trim() ||
      input.conversationId?.trim(),
  );
}

function normalizeSignals(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return Array.from(
    new Set(
      value
        .map((item) => {
          if (typeof item === "string") {
            return item;
          }

          return readString(asRecord(item), "type");
        })
        .filter((item): item is string => Boolean(item))
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}

function readString(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readBoolean(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];

  return typeof value === "boolean" ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
