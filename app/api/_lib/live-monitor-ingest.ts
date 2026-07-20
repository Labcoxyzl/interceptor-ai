import {
  appendMonitorEvent,
  listMonitorEvents,
  upsertLiveMonitorSession,
  type MonitorCall,
  type MonitorEvent,
} from "@/app/api/_lib/live-monitor-store";
import {
  assessLiveConversationRisk,
  liveRiskEndCallMessage,
  type LiveRiskAssessment,
  type LiveRiskTurn,
} from "@/integrations/openai-live-risk";
import {
  normalizeElevenLabsMonitorEvent,
  type NormalizedElevenLabsMonitorEvent,
} from "@/integrations/elevenlabs-monitor";

export type LiveMonitorControl =
  | {
      command: "end_call";
      reason: string;
      message: string;
    }
  | null;

export type LiveMonitorIngestResult =
  | {
      ignored: true;
      sessionId: string | null;
      event: null;
      assessment: null;
      control: null;
    }
  | {
      ignored: false;
      sessionId: string;
      session: MonitorCall;
      event: MonitorEvent;
      assessment: LiveRiskAssessment | null;
      control: LiveMonitorControl;
    };

export async function ingestElevenLabsLiveMonitorEvent(input: {
  sessionId?: string | null;
  callSid?: string | null;
  conversationId?: string | null;
  agentId?: string | null;
  protectedNumber?: string | null;
  callerNumber?: string | null;
  event: unknown;
  now?: Date;
}): Promise<LiveMonitorIngestResult> {
  const normalized = normalizeElevenLabsMonitorEvent(input.event, {
    callId: input.sessionId ?? input.callSid ?? input.conversationId ?? undefined,
  });

  if (!normalized) {
    return {
      ignored: true,
      sessionId: input.sessionId ?? input.callSid ?? input.conversationId ?? null,
      event: null,
      assessment: null,
      control: null,
    };
  }

  const now = input.now ?? new Date();
  const timestamp = now.toISOString();
  const conversationId =
    input.conversationId ?? normalized.conversationId ?? null;
  const session = await upsertLiveMonitorSession(
    {
      sessionId: input.sessionId,
      callSid: input.callSid,
      conversationId,
      agentId: input.agentId,
      protectedNumber: input.protectedNumber,
      callerNumber: input.callerNumber,
      status: "active",
      monitoringStatus: "streaming",
      lastEventAt: timestamp,
    },
    now,
  );

  if (normalized.kind === "provider") {
    const event = await appendProviderEvent({
      sessionId: session.id,
      conversationId,
      normalized,
      timestamp,
    });

    return {
      ignored: false,
      sessionId: session.id,
      session,
      event,
      assessment: null,
      control: null,
    };
  }

  const turns = await buildAssessmentTurns({
    sessionId: session.id,
    currentTurn: {
      speaker: normalized.speaker,
      text: normalized.text,
      at:
        normalized.timeInCallSecs === null
          ? undefined
          : `${normalized.timeInCallSecs}s`,
    },
  });
  const assessment = await assessLiveConversationRisk({
    sessionId: session.id,
    conversationId,
    turns,
  });
  const currentTurnSignals = signalsForAssessmentTurn({
    assessment,
    speaker: normalized.speaker,
    turnIndex: turns.length - 1,
    turnText: normalized.text,
  });
  const transcriptEvent = await appendMonitorEvent({
    idempotencyKey: normalized.idempotencyKey,
    sessionId: session.id,
    conversationId,
    eventType: normalized.eventType,
    speaker: normalized.speaker,
    text: normalized.text,
    signals: currentTurnSignals,
    riskDelta: assessment.riskScore,
    providerEvent: transcriptProviderEvent(normalized, assessment),
    providerEventAt: normalized.providerEventAt,
    createdAt: timestamp,
  });
  await appendAssessmentEvents({
    sessionId: session.id,
    conversationId,
    idempotencyKey: normalized.idempotencyKey,
    assessment,
    timestamp,
  });
  const updatedSession = await upsertLiveMonitorSession(
    {
      sessionId: session.id,
      callSid: input.callSid ?? session.callSid,
      conversationId,
      agentId: input.agentId ?? session.agentId,
      protectedNumber: input.protectedNumber,
      callerNumber: input.callerNumber,
      status: "active",
      monitoringStatus: "streaming",
      riskLevel: assessment.riskLevel,
      riskScore: assessment.riskScore,
      decision: assessment.decision,
      lastEventAt: timestamp,
    },
    now,
  );

  return {
    ignored: false,
    sessionId: session.id,
    session: updatedSession,
    event: transcriptEvent,
    assessment,
    control: controlForAssessment(assessment),
  };
}

async function buildAssessmentTurns(input: {
  sessionId: string;
  currentTurn: LiveRiskTurn;
}) {
  const previousEvents = await listMonitorEvents(input.sessionId, 40);
  const previousTurns = previousEvents
    .filter((event) => event.text && event.speaker)
    .filter((event) =>
      ["transcript.turn", "post_call_transcript"].includes(event.eventType),
    )
    .map((event) => ({
      speaker: speakerForAssessment(event.speaker),
      text: event.text!,
      at: event.providerEventAt ?? event.createdAt,
    }));

  return [...previousTurns, input.currentTurn].slice(-30);
}

function speakerForAssessment(speaker: string | null): LiveRiskTurn["speaker"] {
  if (speaker === "agent" || speaker === "system") {
    return speaker;
  }

  return "caller";
}

function controlForAssessment(assessment: LiveRiskAssessment): LiveMonitorControl {
  if (!assessment.shouldEndCall) {
    return null;
  }

  return {
    command: "end_call",
    reason: assessment.endCallReason ?? "malicious_or_high_risk_scam",
    message: assessment.agentInstruction ?? liveRiskEndCallMessage(),
  };
}

function signalsForAssessmentTurn(input: {
  assessment: LiveRiskAssessment;
  speaker: "caller" | "agent" | "system";
  turnIndex: number;
  turnText: string;
}) {
  if (input.speaker !== "caller") {
    return [];
  }

  const attributedSignals =
    input.assessment.turnSignals.find(
      (turnSignal) => turnSignal.turnIndex === input.turnIndex,
    )?.signalTypes ?? [];

  if (attributedSignals.length > 0) {
    return attributedSignals;
  }

  const normalizedTurnText = normalizeSignalText(input.turnText);

  if (!normalizedTurnText) {
    return [];
  }

  return input.assessment.signals
    .filter((signal) =>
      signal.evidence.some((evidence) => {
        const normalizedEvidence = normalizeSignalText(evidence);

        return (
          normalizedEvidence.length > 0 &&
          (normalizedTurnText.includes(normalizedEvidence) ||
            normalizedEvidence.includes(normalizedTurnText))
        );
      }),
    )
    .map((signal) => signal.type);
}

function normalizeSignalText(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function appendProviderEvent(input: {
  sessionId: string;
  conversationId: string | null;
  normalized: NormalizedElevenLabsMonitorEvent;
  timestamp: string;
}) {
  return appendMonitorEvent({
    idempotencyKey: input.normalized.idempotencyKey,
    sessionId: input.sessionId,
    conversationId: input.conversationId,
    eventType: input.normalized.eventType,
    providerEvent: {
      source: "elevenlabs_monitor",
      providerEventType: input.normalized.providerEventType,
      providerEventId: input.normalized.providerEventId,
    },
    providerEventAt: input.normalized.providerEventAt,
    createdAt: input.timestamp,
  });
}

async function appendAssessmentEvents(input: {
  sessionId: string;
  conversationId: string | null;
  idempotencyKey: string;
  assessment: LiveRiskAssessment;
  timestamp: string;
}) {
  await appendMonitorEvent({
    idempotencyKey: `${input.idempotencyKey}:risk`,
    sessionId: input.sessionId,
    conversationId: input.conversationId,
    eventType: "risk.updated",
    signals: input.assessment.signals,
    riskDelta: input.assessment.riskScore,
    providerEvent: {
      source: input.assessment.used
        ? "openai_live_risk"
        : "deterministic_live_risk_fallback",
      model: input.assessment.model,
      reasoningEffort: input.assessment.reasoningEffort,
      riskLevel: input.assessment.riskLevel,
      riskScore: input.assessment.riskScore,
      confidence: input.assessment.confidence,
      summary: input.assessment.summary,
      fallback: input.assessment.fallback,
      reason: input.assessment.fallback ? input.assessment.reason : undefined,
    },
    createdAt: input.timestamp,
  });

  await appendMonitorEvent({
    idempotencyKey: `${input.idempotencyKey}:decision`,
    sessionId: input.sessionId,
    conversationId: input.conversationId,
    eventType: "decision.updated",
    signals: input.assessment.signals,
    riskDelta: input.assessment.riskScore,
    providerEvent: {
      source: "live_risk_supervisor",
      decision: input.assessment.decision,
      shouldEndCall: input.assessment.shouldEndCall,
      endCallReason: input.assessment.endCallReason,
      agentInstruction: input.assessment.agentInstruction,
    },
    createdAt: input.timestamp,
  });
}

function transcriptProviderEvent(
  normalized: Extract<NormalizedElevenLabsMonitorEvent, { kind: "transcript" }>,
  assessment: LiveRiskAssessment,
) {
  return {
    source: "elevenlabs_monitor",
    providerEventType: normalized.providerEventType,
    providerEventId: normalized.providerEventId,
    isFinal: normalized.isFinal,
    timeInCallSecs: normalized.timeInCallSecs,
    supervisor: {
      source: assessment.used ? "openai_live_risk" : "deterministic_fallback",
      model: assessment.model,
      fallback: assessment.fallback,
      reason: assessment.fallback ? assessment.reason : undefined,
    },
  };
}
