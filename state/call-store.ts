import { evaluateDecision } from "@/domain/decision-engine";
import { demoFamilies, demoScenarios } from "@/domain/demo-scenarios";
import { appendLedgerEntry, validateLedgerChain } from "@/domain/ledger";
import { createReportPackage } from "@/domain/report-package";
import { classifyRisk } from "@/domain/risk-engine";
import {
  extractScamSignature,
  matchScamSignature,
  upsertScamSignature,
} from "@/domain/signature-network";
import type {
  Call,
  CallStatus,
  DecisionEvent,
  DemoScenario,
  Family,
  JsonValue,
  LedgerEntry,
  RiskClassification,
  RiskEvent,
  ScamReportPackage,
  ScamSignature,
  ScenarioTurn,
  TranscriptTurn,
} from "@/domain/types";

export type CallStoreState = {
  mode: "scripted" | "voice" | "fallback";
  families: Family[];
  activeCallId: string | null;
  calls: Record<string, Call>;
  transcript: TranscriptTurn[];
  riskEvents: RiskEvent[];
  decisions: DecisionEvent[];
  ledger: LedgerEntry[];
  reports: ScamReportPackage[];
  signatures: ScamSignature[];
  currentRisk: RiskClassification | null;
  eventSeq: number;
};

export type CallStoreAction =
  | {
      type: "START_SCENARIO";
      scenario: DemoScenario;
      now?: string;
    }
  | {
      type: "INJECT_TURN";
      turn: ScenarioTurn;
      now?: string;
      completeCall?: boolean;
    }
  | {
      type: "COMPLETE_CALL";
      now?: string;
    }
  | {
      type: "TAMPER_LEDGER_PAYLOAD";
      entryId: string;
      field: string;
      value: JsonValue;
    }
  | {
      type: "RESET";
    };

const BASE_TIMESTAMP = "2026-06-21T00:00:00.000Z";

const statusForDecision: Record<DecisionEvent["decision"], CallStatus> = {
  CONNECT_PARENT: "connected",
  TAKE_MESSAGE: "message_taken",
  PASS_WITH_FLAG: "flagged",
  BLOCK_AND_REPORT: "blocked",
};

const timestampForSeq = (seq: number): string => {
  const date = new Date(BASE_TIMESTAMP);
  date.setUTCSeconds(date.getUTCSeconds() + seq);
  return date.toISOString();
};

const nextTimestamp = (state: CallStoreState, explicitNow?: string): string =>
  explicitNow ?? timestampForSeq(state.eventSeq);

const callIdForScenario = (scenario: DemoScenario): string => `${scenario.id}_call`;

const createCallForScenario = (
  scenario: DemoScenario,
  now: string,
): Call => ({
  id: callIdForScenario(scenario),
  version: "v1_web_sim",
  familyId: scenario.familyId,
  scenarioId: scenario.id,
  fromNumber: scenario.callerNumber,
  toNumber: scenario.toNumber,
  callerLabel: scenario.callerLabel,
  status: "screening",
  riskScore: 0,
  riskLevel: "LOW",
  startedAt: now,
});

export const createInitialCallState = (
  overrides: Partial<CallStoreState> = {},
): CallStoreState => ({
  mode: "scripted",
  families: demoFamilies,
  activeCallId: null,
  calls: {},
  transcript: [],
  riskEvents: [],
  decisions: [],
  ledger: [],
  reports: [],
  signatures: [],
  currentRisk: null,
  eventSeq: 0,
  ...overrides,
});

const toTranscriptTurn = (
  callId: string,
  turn: ScenarioTurn,
  seq: number,
  now: string,
): TranscriptTurn => ({
  id: `${callId}_turn_${seq}`,
  callId,
  seq,
  speaker: turn.speaker,
  text: turn.text,
  isPartial: false,
  createdAt: now,
});

const riskEventsFromClassification = (
  risk: RiskClassification,
  now: string,
): RiskEvent[] =>
  risk.triggeredSignals.map((signal, index) => ({
    id: `${risk.callId}_risk_${signal.name}_${index + 1}`,
    callId: risk.callId,
    signal: signal.name,
    severity: signal.severity,
    evidence: signal.evidence,
    scoreDelta: signal.scoreDelta,
    createdAt: now,
  }));

const activeCall = (state: CallStoreState): Call | null =>
  state.activeCallId ? state.calls[state.activeCallId] ?? null : null;

const scenarioForCall = (call: Call): DemoScenario | null =>
  demoScenarios.find((scenario) => scenario.id === call.scenarioId) ?? null;

const callTranscript = (
  state: CallStoreState,
  callId: string,
): TranscriptTurn[] => state.transcript.filter((turn) => turn.callId === callId);

const isTerminalStatus = (status: CallStatus): boolean =>
  ["connected", "message_taken", "flagged", "blocked", "ended"].includes(status);

const ledgerPayloadForDecision = (
  call: Call,
  transcript: TranscriptTurn[],
  risk: RiskClassification,
  decision: DecisionEvent,
): JsonValue => ({
  callId: call.id,
  decision: decision.decision,
  reason: decision.reason,
  riskLevel: risk.riskLevel,
  riskScore: risk.score,
  triggeredSignals: risk.triggeredSignals.map((signal) => signal.name),
  transcript: transcript.map((turn) => ({
    seq: turn.seq,
    speaker: turn.speaker,
    text: turn.text,
  })),
});

const ledgerPayloadForSignature = (
  signature: ScamSignature,
  eventType: "SIGNATURE_CREATED" | "SIGNATURE_MATCHED",
): JsonValue => ({
  eventType,
  signatureHash: signature.signatureHash,
  claimedAuthority: signature.claimedAuthority,
  askType: signature.askType,
  pressurePattern: signature.pressurePattern,
  familyHitCount: signature.familyHitCount,
});

const ledgerPayloadForReport = (report: ScamReportPackage): JsonValue => ({
  status: report.status,
  suspectedScamType: report.suspectedScamType,
  triggeredSignals: report.triggeredSignals,
  signatureHash: report.signatureHash,
});

const appendDecisionLedger = (
  state: CallStoreState,
  call: Call,
  transcript: TranscriptTurn[],
  risk: RiskClassification,
  decision: DecisionEvent,
  now: string,
): { entries: LedgerEntry[]; decisionEntry: LedgerEntry } => {
  const result = appendLedgerEntry(state.ledger, {
    id: `${call.id}_ledger_decision_${state.ledger.length + 1}`,
    familyId: call.familyId,
    callId: call.id,
    eventType: "CALL_DECISION",
    timestamp: now,
    payload: ledgerPayloadForDecision(call, transcript, risk, decision),
  });

  return {
    entries: result.entries,
    decisionEntry: result.entry,
  };
};

const finalizeCall = (
  state: CallStoreState,
  risk: RiskClassification,
  now: string,
): CallStoreState => {
  const call = activeCall(state);

  if (!call || isTerminalStatus(call.status)) {
    return state;
  }

  const scenario = scenarioForCall(call);
  const decision = evaluateDecision({
    callId: call.id,
    risk,
    safeCallDecision: scenario?.safeCallDecision,
    now,
  });
  const completedCall: Call = {
    ...call,
    status: statusForDecision[decision.decision],
    decision: decision.decision,
    riskScore: risk.score,
    riskLevel: risk.riskLevel,
    endedAt: now,
  };
  const transcript = callTranscript(state, call.id);
  const decisionLedger = appendDecisionLedger(
    state,
    completedCall,
    transcript,
    risk,
    decision,
    now,
  );

  if (decision.decision !== "BLOCK_AND_REPORT") {
    return {
      ...state,
      calls: {
        ...state.calls,
        [call.id]: completedCall,
      },
      decisions: [...state.decisions, decision],
      ledger: decisionLedger.entries,
      currentRisk: risk,
    };
  }

  const existingMatch = matchScamSignature(transcript, state.signatures);
  const signature = extractScamSignature({
    callId: call.id,
    transcript,
    now,
  });
  const signatures = upsertScamSignature(state.signatures, signature);
  const storedSignature =
    signatures.find((item) => item.signatureHash === signature.signatureHash) ??
    signature;
  const signatureLedger = appendLedgerEntry(decisionLedger.entries, {
    id: `${call.id}_ledger_signature_${decisionLedger.entries.length + 1}`,
    familyId: call.familyId,
    callId: call.id,
    eventType: existingMatch ? "SIGNATURE_MATCHED" : "SIGNATURE_CREATED",
    timestamp: now,
    payload: ledgerPayloadForSignature(
      storedSignature,
      existingMatch ? "SIGNATURE_MATCHED" : "SIGNATURE_CREATED",
    ),
  });
  const report = createReportPackage({
    call: completedCall,
    transcript,
    risk,
    ledgerEntryHash: decisionLedger.decisionEntry.entryHash,
    signatureHash: storedSignature.signatureHash,
  });
  const reportLedger = report
    ? appendLedgerEntry(signatureLedger.entries, {
        id: `${call.id}_ledger_report_${signatureLedger.entries.length + 1}`,
        familyId: call.familyId,
        callId: call.id,
        eventType: "REPORT_CREATED",
        timestamp: now,
        payload: ledgerPayloadForReport(report),
      })
    : signatureLedger;

  return {
    ...state,
    calls: {
      ...state.calls,
      [call.id]: completedCall,
    },
    decisions: [...state.decisions, decision],
    ledger: reportLedger.entries,
    reports: report ? [...state.reports, report] : state.reports,
    signatures,
    currentRisk: risk,
  };
};

const classifyActiveCall = (
  state: CallStoreState,
  call: Call,
  transcript: TranscriptTurn[],
): RiskClassification => {
  const signatureMatch = matchScamSignature(transcript, state.signatures);

  return classifyRisk({
    callId: call.id,
    transcript,
    knownSignatureMatch: Boolean(signatureMatch),
  });
};

const injectTurn = (
  state: CallStoreState,
  turn: ScenarioTurn,
  now: string,
  completeCall: boolean,
): CallStoreState => {
  const call = activeCall(state);

  if (!call || isTerminalStatus(call.status)) {
    return state;
  }

  const seq = callTranscript(state, call.id).length + 1;
  const transcriptTurn = toTranscriptTurn(call.id, turn, seq, now);
  const transcript = [...state.transcript, transcriptTurn];
  const baseState: CallStoreState = {
    ...state,
    transcript,
    eventSeq: state.eventSeq + 1,
  };

  if (turn.speaker !== "caller") {
    return baseState;
  }

  const currentTranscript = transcript.filter((item) => item.callId === call.id);
  const risk = classifyActiveCall(baseState, call, currentTranscript);
  const riskEvents = riskEventsFromClassification(risk, now);
  const riskState: CallStoreState = {
    ...baseState,
    currentRisk: risk,
    riskEvents: [
      ...baseState.riskEvents.filter((event) => event.callId !== call.id),
      ...riskEvents,
    ],
    calls: {
      ...baseState.calls,
      [call.id]: {
        ...call,
        riskScore: risk.score,
        riskLevel: risk.riskLevel,
      },
    },
  };
  const provisionalDecision = evaluateDecision({
    callId: call.id,
    risk,
    safeCallDecision: scenarioForCall(call)?.safeCallDecision,
    now,
  });

  if (provisionalDecision.decision === "BLOCK_AND_REPORT" || completeCall) {
    return finalizeCall(riskState, risk, now);
  }

  return riskState;
};

const seedSignatureForScenario = (
  state: CallStoreState,
  scenarioId: string,
): CallStoreState => {
  const scenario = demoScenarios.find((item) => item.id === scenarioId);

  if (!scenario) {
    return state;
  }

  const callId = callIdForScenario(scenario);
  const transcript = scenario.turns.map((turn, index) =>
    toTranscriptTurn(callId, turn, index + 1, timestampForSeq(index)),
  );
  const signature = extractScamSignature({
    callId,
    transcript,
    now: timestampForSeq(0),
  });

  return {
    ...state,
    signatures: upsertScamSignature(state.signatures, signature),
  };
};

export const callStoreReducer = (
  state: CallStoreState,
  action: CallStoreAction,
): CallStoreState => {
  if (action.type === "RESET") {
    return createInitialCallState();
  }

  if (action.type === "START_SCENARIO") {
    const now = nextTimestamp(state, action.now);
    const call = createCallForScenario(action.scenario, now);

    return {
      ...state,
      activeCallId: call.id,
      calls: {
        ...state.calls,
        [call.id]: call,
      },
      currentRisk: null,
      eventSeq: state.eventSeq + 1,
    };
  }

  if (action.type === "INJECT_TURN") {
    return injectTurn(
      state,
      action.turn,
      nextTimestamp(state, action.now),
      Boolean(action.completeCall),
    );
  }

  if (action.type === "COMPLETE_CALL") {
    const call = activeCall(state);
    const risk =
      state.currentRisk ??
      (call
        ? classifyActiveCall(state, call, callTranscript(state, call.id))
        : null);

    return risk
      ? finalizeCall(state, risk, nextTimestamp(state, action.now))
      : state;
  }

  if (action.type === "TAMPER_LEDGER_PAYLOAD") {
    return {
      ...state,
      ledger: state.ledger.map((entry) =>
        entry.id === action.entryId
          ? {
              ...entry,
              payload:
                typeof entry.payload === "object" &&
                entry.payload !== null &&
                !Array.isArray(entry.payload)
                  ? {
                      ...entry.payload,
                      [action.field]: action.value,
                    }
                  : entry.payload,
            }
          : entry,
      ),
    };
  }

  return state;
};

export const runScenario = (
  scenario: DemoScenario,
  initialState: CallStoreState = createInitialCallState(),
): CallStoreState => {
  const seededState = scenario.preseedSignatureScenarioId
    ? seedSignatureForScenario(initialState, scenario.preseedSignatureScenarioId)
    : initialState;
  const started = callStoreReducer(seededState, {
    type: "START_SCENARIO",
    scenario,
    now: BASE_TIMESTAMP,
  });

  return scenario.turns.reduce<CallStoreState>((state, turn, index) => {
    const isLastTurn = index === scenario.turns.length - 1;

    return callStoreReducer(state, {
      type: "INJECT_TURN",
      turn,
      now: timestampForSeq(index + 1),
      completeCall: isLastTurn,
    });
  }, started);
};

export const validateStateLedger = (state: CallStoreState) =>
  validateLedgerChain(state.ledger);
