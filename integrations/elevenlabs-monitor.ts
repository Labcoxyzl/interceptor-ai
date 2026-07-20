import {
  classifyTranscript,
  evaluateDecision,
  type DecisionEvent,
  type RiskClassification,
  type RiskSignal,
} from "@/app/api/_lib/trust-engine";

type ProviderRecord = Record<string, unknown>;

export type MonitorSpeaker = "caller" | "agent" | "system";

type NormalizedMonitorBase = {
  conversationId: string | null;
  providerEventId: string | null;
  providerEventType: string | null;
  idempotencyKey: string;
  providerEvent: ProviderRecord;
  providerEventAt: string | null;
  timeInCallSecs: number | null;
};

export type NormalizedMonitorTranscriptEvent = NormalizedMonitorBase & {
  kind: "transcript";
  eventType: "transcript.turn";
  speaker: MonitorSpeaker;
  text: string;
  isFinal: boolean;
  signals: RiskSignal[];
  riskDelta: number;
  risk: RiskClassification | null;
  decision: DecisionEvent | null;
};

export type NormalizedMonitorProviderEvent = NormalizedMonitorBase & {
  kind: "provider";
  eventType: "provider.event";
};

export type NormalizedElevenLabsMonitorEvent =
  | NormalizedMonitorTranscriptEvent
  | NormalizedMonitorProviderEvent;

export type NormalizeElevenLabsMonitorEventOptions = {
  callId?: string;
  knownSignatureMatch?: boolean;
};

const providerTypeKeys = ["type", "event_type", "eventType", "event", "name"];
const conversationIdKeys = [
  "conversation_id",
  "conversationId",
  "conversation",
];
const providerEventIdKeys = [
  "event_id",
  "eventId",
  "message_id",
  "messageId",
  "id",
];
const transcriptTextKeys = [
  "text",
  "message",
  "transcript",
  "content",
  "response",
];
const roleKeys = ["role", "speaker", "source", "sender"];
const finalityKeys = ["is_final", "isFinal", "final"];
const statusKeys = ["status", "state", "message_type", "messageType"];
const timestampKeys = ["timestamp", "event_timestamp", "created_at", "createdAt"];
const timeInCallKeys = [
  "time_in_call_secs",
  "timeInCallSecs",
  "time_in_call_seconds",
  "timeInCallSeconds",
  "elapsed_time",
  "elapsedTime",
];
const nestedRecordKeys = [
  "data",
  "payload",
  "event",
  "message",
  "user_transcript",
  "userTranscript",
  "agent_response",
  "agentResponse",
  "metadata",
];

export function normalizeElevenLabsMonitorEvent(
  event: unknown,
  options: NormalizeElevenLabsMonitorEventOptions = {},
): NormalizedElevenLabsMonitorEvent | null {
  if (!isRecord(event)) {
    return null;
  }

  const records = collectLookupRecords(event);
  const providerEventType = resolveProviderEventType(event, records);
  const text = resolveTranscriptText(event, records, providerEventType);
  const speaker = resolveSpeaker(records, providerEventType);
  const conversationId = firstString(records, conversationIdKeys) ?? null;
  const providerEventId = firstString(records, providerEventIdKeys) ?? null;
  const providerEventAt = resolveProviderEventAt(records);
  const timeInCallSecs = firstNumber(records, timeInCallKeys) ?? null;
  const idempotencyKey =
    extractElevenLabsMonitorIdempotencyKey(event) ??
    buildDerivedIdempotencyKey({
      conversationId,
      providerEventType,
      speaker,
      text,
      providerEventAt,
      timeInCallSecs,
    });
  const base = {
    conversationId,
    providerEventId,
    providerEventType,
    idempotencyKey,
    providerEvent: { ...event },
    providerEventAt,
    timeInCallSecs,
  };

  if (text && speaker && isTranscriptCandidate(providerEventType, speaker)) {
    return normalizeTranscriptEvent({
      ...base,
      speaker,
      text,
      isFinal: resolveFinality(records, providerEventType),
      options,
    });
  }

  if (providerEventType || conversationId || providerEventId) {
    return {
      ...base,
      kind: "provider",
      eventType: "provider.event",
    };
  }

  return null;
}

export function extractElevenLabsMonitorIdempotencyKey(event: unknown) {
  if (!isRecord(event)) {
    return null;
  }

  const records = collectLookupRecords(event);
  const providerEventId = firstString(records, providerEventIdKeys);

  if (!providerEventId) {
    return null;
  }

  return `elevenlabs-monitor:${firstString(records, conversationIdKeys) ?? "unknown"}:${providerEventId}`;
}

function normalizeTranscriptEvent(
  input: NormalizedMonitorBase & {
    speaker: MonitorSpeaker;
    text: string;
    isFinal: boolean;
    options: NormalizeElevenLabsMonitorEventOptions;
  },
): NormalizedMonitorTranscriptEvent {
  const risk =
    input.speaker === "caller"
      ? classifyTranscript({
          callId:
            input.options.callId ??
            input.conversationId ??
            input.providerEventId ??
            "elevenlabs-monitor-event",
          transcript: [
            {
              speaker: "caller",
              text: input.text,
              at:
                input.timeInCallSecs === null
                  ? undefined
                  : `${input.timeInCallSecs}s`,
            },
          ],
          knownSignatureMatch: input.options.knownSignatureMatch,
        })
      : null;
  const decision = risk
    ? evaluateDecision({
        callId:
          input.options.callId ??
          input.conversationId ??
          input.providerEventId ??
          "elevenlabs-monitor-event",
        risk,
      })
    : null;

  return {
    conversationId: input.conversationId,
    providerEventId: input.providerEventId,
    providerEventType: input.providerEventType,
    idempotencyKey: input.idempotencyKey,
    providerEvent: input.providerEvent,
    providerEventAt: input.providerEventAt,
    timeInCallSecs: input.timeInCallSecs,
    kind: "transcript",
    eventType: "transcript.turn",
    speaker: input.speaker,
    text: input.text,
    isFinal: input.isFinal,
    signals: risk?.signals ?? [],
    riskDelta: risk?.score ?? 0,
    risk,
    decision,
  };
}

function resolveProviderEventType(
  event: ProviderRecord,
  records: ProviderRecord[],
) {
  const explicitType = firstString(records, providerTypeKeys);

  if (explicitType) {
    return explicitType;
  }

  if (readValue(event, ["user_transcript", "userTranscript"]) !== undefined) {
    return "user_transcript";
  }

  if (readValue(event, ["agent_response", "agentResponse"]) !== undefined) {
    return "agent_response";
  }

  return null;
}

function resolveTranscriptText(
  event: ProviderRecord,
  records: ProviderRecord[],
  providerEventType: string | null,
) {
  const userTranscript = readValue(event, ["user_transcript", "userTranscript"]);
  const agentResponse = readValue(event, ["agent_response", "agentResponse"]);
  const providerType = providerEventType?.toLowerCase() ?? "";
  const directTranscriptText =
    providerType.includes("user_transcript") || providerType.includes("agent_response")
      ? stringFromProviderValue(userTranscript) ??
        stringFromProviderValue(agentResponse)
      : undefined;

  return directTranscriptText ?? firstString(records, transcriptTextKeys) ?? null;
}

function stringFromProviderValue(value: unknown) {
  if (typeof value === "string" && value.trim()) {
    return value.trim().slice(0, 4_000);
  }

  if (!isRecord(value)) {
    return undefined;
  }

  return firstString(collectLookupRecords(value), transcriptTextKeys)?.slice(0, 4_000);
}

function resolveSpeaker(
  records: ProviderRecord[],
  providerEventType: string | null,
): MonitorSpeaker | null {
  const explicitSpeaker = roleToSpeaker(firstString(records, roleKeys));

  if (explicitSpeaker) {
    return explicitSpeaker;
  }

  const providerType = providerEventType?.toLowerCase() ?? "";

  if (providerType.includes("agent_response")) {
    return "agent";
  }

  if (providerType.includes("user_transcript") || providerType.includes("transcript")) {
    return "caller";
  }

  return null;
}

function roleToSpeaker(role: string | undefined): MonitorSpeaker | null {
  const normalized = role?.trim().toLowerCase();

  if (!normalized) {
    return null;
  }

  if (
    ["user", "human", "caller", "customer", "participant"].some((candidate) =>
      normalized.includes(candidate),
    )
  ) {
    return "caller";
  }

  if (
    ["agent", "assistant", "ai", "bot", "jane"].some((candidate) =>
      normalized.includes(candidate),
    )
  ) {
    return "agent";
  }

  if (normalized.includes("system") || normalized.includes("monitor")) {
    return "system";
  }

  return null;
}

function isTranscriptCandidate(
  providerEventType: string | null,
  speaker: MonitorSpeaker,
) {
  const providerType = providerEventType?.toLowerCase() ?? "";

  return (
    speaker === "caller" ||
    speaker === "agent" ||
    providerType.includes("transcript") ||
    providerType.includes("agent_response")
  );
}

function resolveFinality(
  records: ProviderRecord[],
  providerEventType: string | null,
) {
  const explicitFinality = firstBoolean(records, finalityKeys);

  if (explicitFinality !== undefined) {
    return explicitFinality;
  }

  const status = firstString(records, statusKeys)?.toLowerCase();
  const providerType = providerEventType?.toLowerCase() ?? "";
  const finalityText = `${providerType} ${status ?? ""}`;

  if (finalityText.includes("partial") || finalityText.includes("delta")) {
    return false;
  }

  if (
    finalityText.includes("final") ||
    finalityText.includes("complete") ||
    finalityText.includes("done")
  ) {
    return true;
  }

  return true;
}

function resolveProviderEventAt(records: ProviderRecord[]) {
  const timestamp = firstValue(records, timestampKeys);

  if (timestamp === undefined) {
    return null;
  }

  if (timestamp instanceof Date && Number.isFinite(timestamp.getTime())) {
    return timestamp.toISOString();
  }

  if (typeof timestamp === "number" && Number.isFinite(timestamp)) {
    return timestampToIso(timestamp);
  }

  if (typeof timestamp !== "string" || !timestamp.trim()) {
    return null;
  }

  const trimmed = timestamp.trim();
  const numericTimestamp = Number(trimmed);

  if (Number.isFinite(numericTimestamp)) {
    return timestampToIso(numericTimestamp);
  }

  const parsedTime = Date.parse(trimmed);

  return Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : null;
}

function timestampToIso(timestamp: number) {
  if (timestamp > 1_000_000_000_000) {
    return new Date(timestamp).toISOString();
  }

  if (timestamp > 1_000_000_000) {
    return new Date(timestamp * 1_000).toISOString();
  }

  return null;
}

function buildDerivedIdempotencyKey(input: {
  conversationId: string | null;
  providerEventType: string | null;
  speaker: MonitorSpeaker | null;
  text: string | null;
  providerEventAt: string | null;
  timeInCallSecs: number | null;
}) {
  const digest = stableHash(
    [
      input.providerEventType ?? "unknown",
      input.speaker ?? "unknown",
      input.text ?? "",
      input.providerEventAt ?? "",
      input.timeInCallSecs ?? "",
    ].join("|"),
  );

  return `elevenlabs-monitor:${input.conversationId ?? "unknown"}:derived-${digest}`;
}

function stableHash(value: string) {
  return [...value]
    .reduce((hash, character) => {
      const nextHash = hash ^ character.charCodeAt(0);

      return Math.imul(nextHash, 16_777_619);
    }, 2_166_136_261)
    .toString(36);
}

function collectLookupRecords(record: ProviderRecord) {
  const firstLevel = nestedRecords(record);
  const secondLevel = firstLevel.flatMap((nestedRecord) => nestedRecords(nestedRecord));

  return [record, ...firstLevel, ...secondLevel];
}

function nestedRecords(record: ProviderRecord) {
  return nestedRecordKeys.flatMap((key) => {
    const value = readValue(record, [key]);

    return isRecord(value) ? [value] : [];
  });
}

function firstString(records: ProviderRecord[], keys: string[]) {
  const value = firstValue(records, keys);

  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, 4_000)
    : undefined;
}

function firstNumber(records: ProviderRecord[], keys: string[]) {
  const value = firstValue(records, keys);

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }

  const parsed = Number(value.trim());

  return Number.isFinite(parsed) ? parsed : undefined;
}

function firstBoolean(records: ProviderRecord[], keys: string[]) {
  const value = firstValue(records, keys);

  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value !== "string") {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();

  if (normalized === "true") {
    return true;
  }

  if (normalized === "false") {
    return false;
  }

  return undefined;
}

function firstValue(records: ProviderRecord[], keys: string[]) {
  return records
    .map((record) => readValue(record, keys))
    .find((value) => value !== undefined);
}

function readValue(record: ProviderRecord, keys: string[]) {
  const normalizedKeys = new Set(keys.map((key) => normalizeKey(key)));

  return Object.entries(record).find(([key]) =>
    normalizedKeys.has(normalizeKey(key)),
  )?.[1];
}

function normalizeKey(key: string) {
  return key.replace(/[\s_-]/g, "").toLowerCase();
}

function isRecord(value: unknown): value is ProviderRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
