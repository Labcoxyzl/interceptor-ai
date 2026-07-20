import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { getSupabaseAdminClient } from "@/app/api/_lib/supabase-server";

const ACTIVE_SESSIONS_TABLE = "active_call_sessions";
const LIVE_EVENTS_TABLE = "live_call_events";

export type ActiveCallStatus =
  | "starting"
  | "active"
  | "ended"
  | "finalized"
  | "failed";

export type MonitoringStatus =
  | "pending_conversation_id"
  | "connecting"
  | "streaming"
  | "unavailable"
  | "ended"
  | "error";

export type RiskLevel = "LOW" | "WATCH" | "MEDIUM" | "HIGH" | "BLOCK";

type ActiveCallSessionRow = {
  id: string;
  call_sid: string | null;
  conversation_id: string | null;
  agent_id: string;
  protected_number: string;
  caller_number: string | null;
  status: ActiveCallStatus;
  monitoring_status: MonitoringStatus;
  risk_level: RiskLevel;
  risk_score: number;
  decision: string | null;
  started_at: string;
  ended_at: string | null;
  last_event_at: string | null;
  created_at: string;
  updated_at: string;
};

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

export type TwilioInitSessionInput = {
  callerId: string;
  agentId: string;
  calledNumber: string;
  callSid: string;
};

export type FinalTranscriptTurn = {
  speaker: "caller" | "agent" | "system";
  text: string;
  at?: string;
};

export type FinalizeMonitorSessionInput = {
  conversationId: string;
  callSid?: string | null;
  agentId?: string | null;
  protectedNumber: string;
  callerNumber?: string | null;
  riskLevel: RiskLevel;
  riskScore: number;
  decision: string;
  transcript: FinalTranscriptTurn[];
  signals?: unknown[];
};

export type MonitorCall = {
  id: string;
  callSid: string | null;
  conversationId: string | null;
  agentId: string;
  callerNumberMasked: string;
  protectedNumberMasked: string;
  status: ActiveCallStatus;
  monitoringStatus: MonitoringStatus;
  riskLevel: RiskLevel;
  riskScore: number;
  decision: string | null;
  startedAt: string;
  endedAt: string | null;
  lastEventAt: string | null;
  updatedAt: string;
};

export type MonitorEvent = {
  id: string;
  sessionId: string;
  conversationId: string | null;
  eventType: string;
  speaker: string | null;
  text: string | null;
  signals: unknown[];
  riskDelta: number;
  providerEventAt: string | null;
  createdAt: string;
};

export type UpsertLiveMonitorSessionInput = {
  sessionId?: string | null;
  callSid?: string | null;
  conversationId?: string | null;
  agentId?: string | null;
  protectedNumber?: string | null;
  callerNumber?: string | null;
  status?: ActiveCallStatus;
  monitoringStatus?: MonitoringStatus;
  riskLevel?: RiskLevel;
  riskScore?: number;
  decision?: string | null;
  lastEventAt?: string | null;
};

type MonitorRiskState = {
  riskLevel: RiskLevel;
  riskScore: number;
  decision: string | null;
};

type EventDerivedSessionState = Partial<MonitorRiskState> & {
  terminalAt?: string;
};

export async function upsertTwilioInitSession(
  input: TwilioInitSessionInput,
  now = new Date(),
) {
  const timestamp = now.toISOString();
  const row: ActiveCallSessionRow = {
    id: sessionIdForCallSid(input.callSid),
    call_sid: input.callSid,
    conversation_id: null,
    agent_id: input.agentId,
    protected_number: input.calledNumber,
    caller_number: input.callerId,
    status: "starting",
    monitoring_status: "pending_conversation_id",
    risk_level: "LOW",
    risk_score: 0,
    decision: null,
    started_at: timestamp,
    ended_at: null,
    last_event_at: null,
    created_at: timestamp,
    updated_at: timestamp,
  };

  const { error } = await getSupabaseAdminClient()
    .from(ACTIVE_SESSIONS_TABLE)
    .upsert(row, { onConflict: "call_sid" });

  if (error) {
    throw new Error(`Failed to upsert active call session: ${error.message}`);
  }

  return mapSessionRow(row);
}

export async function listMonitorCalls(limit = 50): Promise<MonitorCall[]> {
  const { data, error } = await getSupabaseAdminClient()
    .from(ACTIVE_SESSIONS_TABLE)
    .select("*")
    .order("started_at", { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to list active call sessions: ${error.message}`);
  }

  const rows = (data ?? []) as ActiveCallSessionRow[];
  const eventsBySession = await listRecentEventsBySessionId(
    rows.map((row) => row.id),
    Math.max(1_000, limit * 40),
  );

  return rows.map((row) => mapSessionRow(row, eventsBySession.get(row.id) ?? []));
}

export async function listMonitorEvents(
  sessionId: string,
  limit = 500,
): Promise<MonitorEvent[]> {
  const { data, error } = await getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to list live call events: ${error.message}`);
  }

  return ((data ?? []) as LiveCallEventRow[]).map(mapEventRow);
}

export async function listMonitorTranscriptEventsByConversationId(
  conversationId: string,
  limit = 500,
): Promise<MonitorEvent[]> {
  const { data, error } = await getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .select("*")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to list live call transcript events: ${error.message}`);
  }

  return ((data ?? []) as LiveCallEventRow[])
    .map(mapEventRow)
    .filter(
      (event) =>
        ["post_call_transcript", "transcript.turn"].includes(event.eventType) &&
        Boolean(event.text?.trim()),
    );
}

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

export async function listRecentMonitorEvents(limit = 100): Promise<MonitorEvent[]> {
  const { data, error } = await getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to list recent live call events: ${error.message}`);
  }

  return ((data ?? []) as LiveCallEventRow[])
    .reverse()
    .map(mapEventRow);
}

export async function findMonitorSession(input: {
  sessionId?: string | null;
  callSid?: string | null;
  conversationId?: string | null;
}): Promise<MonitorCall | null> {
  const row = await findSessionRow(input);

  return row ? mapSessionRow(row) : null;
}

export async function upsertLiveMonitorSession(
  input: UpsertLiveMonitorSessionInput,
  now = new Date(),
): Promise<MonitorCall> {
  const timestamp = now.toISOString();
  const existing = await findSessionRow({
    sessionId: input.sessionId ?? undefined,
    callSid: input.callSid ?? undefined,
    conversationId: input.conversationId ?? undefined,
  });
  const sessionId =
    existing?.id ??
    input.sessionId?.trim() ??
    (input.callSid ? sessionIdForCallSid(input.callSid) : undefined) ??
    input.conversationId?.trim() ??
    `live-${stableIdFragment(timestamp)}`;
  const riskState = mergeRiskState(existing, {
    riskLevel: input.riskLevel,
    riskScore: input.riskScore,
    decision: input.decision,
  });
  const row: ActiveCallSessionRow = {
    id: sessionId,
    call_sid: existing?.call_sid ?? input.callSid ?? null,
    conversation_id: input.conversationId ?? existing?.conversation_id ?? null,
    agent_id: input.agentId ?? existing?.agent_id ?? "unknown",
    protected_number:
      input.protectedNumber ?? existing?.protected_number ?? "unknown",
    caller_number: input.callerNumber ?? existing?.caller_number ?? null,
    status: input.status ?? existing?.status ?? "active",
    monitoring_status:
      input.monitoringStatus ?? existing?.monitoring_status ?? "streaming",
    risk_level: riskState.riskLevel,
    risk_score: riskState.riskScore,
    decision: riskState.decision,
    started_at: existing?.started_at ?? timestamp,
    ended_at: existing?.ended_at ?? null,
    last_event_at: input.lastEventAt ?? existing?.last_event_at ?? timestamp,
    created_at: existing?.created_at ?? timestamp,
    updated_at: timestamp,
  };
  const { error } = await getSupabaseAdminClient()
    .from(ACTIVE_SESSIONS_TABLE)
    .upsert(row, { onConflict: "id" });

  if (error) {
    throw new Error(`Failed to upsert live call session: ${error.message}`);
  }

  return mapSessionRow(row);
}

export async function finalizeMonitorSessionFromPostCall(
  input: FinalizeMonitorSessionInput,
  now = new Date(),
): Promise<MonitorCall> {
  const timestamp = now.toISOString();
  const existing =
    (input.callSid
      ? await findSessionRowById(sessionIdForCallSid(input.callSid))
      : null) ?? (await findSessionRowByConversationId(input.conversationId));
  const sessionId =
    existing?.id ??
    (input.callSid ? sessionIdForCallSid(input.callSid) : input.conversationId);
  const riskState = mergeRiskState(existing, {
    riskLevel: input.riskLevel,
    riskScore: input.riskScore,
    decision: input.decision,
  });
  const row: ActiveCallSessionRow = {
    id: sessionId,
    call_sid: existing?.call_sid ?? input.callSid ?? null,
    conversation_id: input.conversationId,
    agent_id: input.agentId ?? existing?.agent_id ?? "unknown",
    protected_number: input.protectedNumber,
    caller_number: input.callerNumber ?? existing?.caller_number ?? null,
    status: "finalized",
    monitoring_status: "ended",
    risk_level: riskState.riskLevel,
    risk_score: riskState.riskScore,
    decision: riskState.decision,
    started_at: existing?.started_at ?? timestamp,
    ended_at: timestamp,
    last_event_at: timestamp,
    created_at: existing?.created_at ?? timestamp,
    updated_at: timestamp,
  };
  const { error } = await getSupabaseAdminClient()
    .from(ACTIVE_SESSIONS_TABLE)
    .upsert(row, { onConflict: "id" });

  if (error) {
    throw new Error(`Failed to finalize active call session: ${error.message}`);
  }

  await appendMissingFinalTranscriptEvents({
    sessionId,
    conversationId: input.conversationId,
    transcript: input.transcript,
    now: timestamp,
  });

  await appendMonitorEvent({
    sessionId,
    conversationId: input.conversationId,
    eventType: "decision.updated",
    signals: input.signals,
    riskDelta: riskState.riskScore,
    providerEvent: {
      source: "elevenlabs_post_call",
      decision: riskState.decision,
      riskLevel: riskState.riskLevel,
      riskScore: riskState.riskScore,
      postCallDecision: input.decision,
      postCallRiskLevel: input.riskLevel,
      postCallRiskScore: input.riskScore,
      retainedPriorEscalation:
        riskState.decision !== input.decision ||
        riskState.riskLevel !== input.riskLevel ||
        riskState.riskScore !== input.riskScore,
    },
    createdAt: timestamp,
  });

  return mapSessionRow(row);
}

export async function appendMonitorEvent(input: {
  id?: string;
  idempotencyKey?: string;
  sessionId: string;
  conversationId?: string | null;
  eventType: string;
  speaker?: string | null;
  text?: string | null;
  signals?: unknown[];
  riskDelta?: number;
  providerEvent?: unknown;
  providerEventAt?: string | null;
  createdAt?: string;
}) {
  const now = new Date().toISOString();
  const row = {
    id:
      input.id ??
      (input.idempotencyKey
        ? stableUuidFromIdempotencyKey(input.idempotencyKey)
        : randomUUID()),
    session_id: input.sessionId,
    conversation_id: input.conversationId ?? null,
    event_type: input.eventType,
    speaker: input.speaker ?? null,
    text: input.text ?? null,
    signals: input.signals ?? [],
    risk_delta: input.riskDelta ?? 0,
    provider_event: input.providerEvent ?? null,
    provider_event_at: input.providerEventAt ?? null,
    created_at: input.createdAt ?? now,
  };

  const { data, error } = await getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .upsert(row, { onConflict: "id" })
    .select("*")
    .single();

  if (error) {
    throw new Error(`Failed to append live call event: ${error.message}`);
  }

  return mapEventRow(data as LiveCallEventRow);
}

export function sessionIdForCallSid(callSid: string) {
  return callSid;
}

async function findSessionRowById(id: string): Promise<ActiveCallSessionRow | null> {
  const { data, error } = await getSupabaseAdminClient()
    .from(ACTIVE_SESSIONS_TABLE)
    .select("*")
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to read active call session: ${error.message}`);
  }

  return (data as ActiveCallSessionRow | null) ?? null;
}

async function findSessionRowByCallSid(
  callSid: string,
): Promise<ActiveCallSessionRow | null> {
  const { data, error } = await getSupabaseAdminClient()
    .from(ACTIVE_SESSIONS_TABLE)
    .select("*")
    .eq("call_sid", callSid)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to read active call session: ${error.message}`);
  }

  return (data as ActiveCallSessionRow | null) ?? null;
}

async function findSessionRowByConversationId(
  conversationId: string,
): Promise<ActiveCallSessionRow | null> {
  const { data, error } = await getSupabaseAdminClient()
    .from(ACTIVE_SESSIONS_TABLE)
    .select("*")
    .eq("conversation_id", conversationId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to read active call session: ${error.message}`);
  }

  return (data as ActiveCallSessionRow | null) ?? null;
}

async function findSessionRow(input: {
  sessionId?: string | null;
  callSid?: string | null;
  conversationId?: string | null;
}) {
  if (input.sessionId) {
    const row = await findSessionRowById(input.sessionId);

    if (row) {
      return row;
    }
  }

  if (input.callSid) {
    const idRow = await findSessionRowById(sessionIdForCallSid(input.callSid));

    if (idRow) {
      return idRow;
    }

    const callSidRow = await findSessionRowByCallSid(input.callSid);

    if (callSidRow) {
      return callSidRow;
    }
  }

  return input.conversationId
    ? findSessionRowByConversationId(input.conversationId)
    : null;
}

async function appendMissingFinalTranscriptEvents(input: {
  sessionId: string;
  conversationId: string;
  transcript: FinalTranscriptTurn[];
  now: string;
}) {
  if (await hasRecordedTranscriptEvents(input.sessionId)) {
    return;
  }

  const baseTimestamp = new Date(input.now).getTime();

  for (const [index, turn] of input.transcript.entries()) {
    await appendMonitorEvent({
      sessionId: input.sessionId,
      conversationId: input.conversationId,
      eventType: "post_call_transcript",
      speaker: turn.speaker,
      text: turn.text,
      providerEvent: {
        source: "elevenlabs_post_call",
        at: turn.at,
        index,
      },
      createdAt: new Date(baseTimestamp + index).toISOString(),
    });
  }
}

async function hasRecordedTranscriptEvents(sessionId: string) {
  const { data, error } = await getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .select("*")
    .eq("session_id", sessionId)
    .order("created_at", { ascending: true })
    .limit(500);

  if (error) {
    throw new Error(`Failed to list live call transcript events: ${error.message}`);
  }

  return ((data ?? []) as LiveCallEventRow[]).some(
    (event) =>
      ["post_call_transcript", "transcript.turn"].includes(event.event_type) &&
      Boolean(event.text?.trim()),
  );
}

function mapSessionRow(
  row: ActiveCallSessionRow,
  eventRows: LiveCallEventRow[] = [],
): MonitorCall {
  const eventState = deriveSessionStateFromEvents(eventRows);
  const riskState = mergeRiskState(row, {
    riskLevel: eventState.riskLevel,
    riskScore: eventState.riskScore,
    decision: eventState.decision,
  });
  const terminalAt = eventState.terminalAt;
  const status =
    terminalAt && !["finalized", "failed"].includes(row.status)
      ? "ended"
      : row.status;
  const monitoringStatus = terminalAt ? "ended" : row.monitoring_status;
  const endedAt = row.ended_at ?? terminalAt ?? null;
  const lastEventAt = maxIsoTimestamp(row.last_event_at, terminalAt);
  const updatedAt = maxIsoTimestamp(row.updated_at, terminalAt) ?? row.updated_at;

  return {
    id: row.id,
    callSid: row.call_sid,
    conversationId: row.conversation_id,
    agentId: row.agent_id,
    callerNumberMasked: maskPhoneForMonitor(row.caller_number),
    protectedNumberMasked: maskPhoneForMonitor(row.protected_number),
    status,
    monitoringStatus,
    riskLevel: riskState.riskLevel,
    riskScore: riskState.riskScore,
    decision: riskState.decision,
    startedAt: row.started_at,
    endedAt,
    lastEventAt,
    updatedAt,
  };
}

async function listRecentEventsBySessionId(
  sessionIds: string[],
  limit: number,
): Promise<Map<string, LiveCallEventRow[]>> {
  const sessionIdSet = new Set(sessionIds);
  const eventsBySession = new Map<string, LiveCallEventRow[]>();

  if (sessionIdSet.size === 0) {
    return eventsBySession;
  }

  const { data, error } = await getSupabaseAdminClient()
    .from(LIVE_EVENTS_TABLE)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to list recent live call events: ${error.message}`);
  }

  for (const event of (data ?? []) as LiveCallEventRow[]) {
    if (!sessionIdSet.has(event.session_id)) {
      continue;
    }

    eventsBySession.set(event.session_id, [
      ...(eventsBySession.get(event.session_id) ?? []),
      event,
    ]);
  }

  return eventsBySession;
}

function deriveSessionStateFromEvents(
  eventRows: LiveCallEventRow[],
): EventDerivedSessionState {
  return eventRows.reduce<EventDerivedSessionState>((state, event) => {
    const provider = asRecord(event.provider_event);
    const riskLevel = readRiskLevel(provider, "riskLevel");
    const riskScore = readNumber(provider, "riskScore") ?? event.risk_delta;
    const decision = readString(provider, "decision");
    const shouldEndCall = readBoolean(provider, "shouldEndCall");
    const nextRiskState = mergeRiskState(null, {
      riskLevel,
      riskScore,
      decision,
    });
    const mergedRiskState = mergeRiskState(
      {
        risk_level: state.riskLevel ?? "LOW",
        risk_score: state.riskScore ?? 0,
        decision: state.decision ?? null,
      } as ActiveCallSessionRow,
      nextRiskState,
    );
    const terminalAt =
      shouldEndCall === true || nextRiskState.decision === "BLOCK_AND_REPORT"
        ? minIsoTimestamp(state.terminalAt, event.created_at)
        : state.terminalAt;

    return {
      ...mergedRiskState,
      terminalAt,
    };
  }, {});
}

function mapEventRow(row: LiveCallEventRow): MonitorEvent {
  return {
    id: row.id,
    sessionId: row.session_id,
    conversationId: row.conversation_id,
    eventType: row.event_type,
    speaker: row.speaker,
    text: row.text,
    signals: Array.isArray(row.signals) ? row.signals : [],
    riskDelta: row.risk_delta,
    providerEventAt: row.provider_event_at,
    createdAt: row.created_at,
  };
}

function mergeRiskState(
  existing: ActiveCallSessionRow | null,
  incoming: {
    riskLevel?: RiskLevel;
    riskScore?: number;
    decision?: string | null;
  },
): MonitorRiskState {
  const existingState: MonitorRiskState = {
    riskLevel: existing?.risk_level ?? "LOW",
    riskScore: existing?.risk_score ?? 0,
    decision: existing?.decision ?? null,
  };
  const incomingState: MonitorRiskState = {
    riskLevel: incoming.riskLevel ?? existingState.riskLevel,
    riskScore: incoming.riskScore ?? existingState.riskScore,
    decision:
      incoming.decision === undefined ? existingState.decision : incoming.decision,
  };

  if (!existing) {
    return incomingState;
  }

  return {
    riskLevel: strongerRiskLevel(existingState.riskLevel, incomingState.riskLevel),
    riskScore: Math.max(existingState.riskScore, incomingState.riskScore),
    decision: strongerDecision(existingState.decision, incomingState.decision),
  };
}

function strongerRiskLevel(left: RiskLevel, right: RiskLevel): RiskLevel {
  return riskLevelRank(right) > riskLevelRank(left) ? right : left;
}

function riskLevelRank(riskLevel: RiskLevel) {
  return {
    LOW: 0,
    WATCH: 1,
    MEDIUM: 2,
    HIGH: 3,
    BLOCK: 4,
  }[riskLevel];
}

function strongerDecision(left: string | null, right: string | null) {
  if (!left) {
    return right;
  }

  if (!right) {
    return left;
  }

  return decisionRank(right) > decisionRank(left) ? right : left;
}

function decisionRank(decision: string) {
  return (
    {
      CONNECT_PARENT: 1,
      TAKE_MESSAGE: 2,
      PASS_WITH_FLAG: 3,
      BLOCK_AND_REPORT: 4,
    }[decision] ?? 1
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readBoolean(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];

  return typeof value === "boolean" ? value : null;
}

function readNumber(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];

  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readRiskLevel(
  record: Record<string, unknown> | null,
  key: string,
): RiskLevel | undefined {
  const value = readString(record, key);

  return isRiskLevel(value) ? value : undefined;
}

function isRiskLevel(value: string | null): value is RiskLevel {
  return (
    value === "LOW" ||
    value === "WATCH" ||
    value === "MEDIUM" ||
    value === "HIGH" ||
    value === "BLOCK"
  );
}

function maxIsoTimestamp(left: string | null, right: string | undefined) {
  if (!left) {
    return right ?? null;
  }

  if (!right) {
    return left;
  }

  return right > left ? right : left;
}

function minIsoTimestamp(left: string | undefined, right: string) {
  return left && left < right ? left : right;
}

function maskPhoneForMonitor(phoneNumber: string | null) {
  if (!phoneNumber) {
    return "Unknown";
  }

  const compacted = phoneNumber.replace(/[\s().-]/g, "");

  if (compacted.length <= 6) {
    return "****";
  }

  const visiblePrefix = compacted.slice(0, Math.min(3, compacted.length));
  const visibleSuffix = compacted.slice(-4);

  return `${visiblePrefix} **** ${visibleSuffix}`;
}

function stableUuidFromIdempotencyKey(idempotencyKey: string) {
  const hex = createHash("sha256").update(idempotencyKey).digest("hex");
  const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);

  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

function stableIdFragment(value: string) {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}
