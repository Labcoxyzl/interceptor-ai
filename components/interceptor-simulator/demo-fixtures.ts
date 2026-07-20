import {
  demoFamilies as domainFamilies,
  demoScenarios as domainScenarios,
} from "@/domain/demo-scenarios";
import type {
  DemoScenario as DomainDemoScenario,
  Family as DomainFamily,
  LedgerEntry,
  RiskEvent,
  ScamSignature,
  TranscriptTurn as DomainTranscriptTurn,
} from "@/domain/types";
import {
  callStoreReducer,
  createInitialCallState,
  runScenario as runEngineScenario,
  validateStateLedger,
  type CallStoreState,
} from "@/state/call-store";

import type {
  DemoScenario,
  Family,
  FamilyId,
  LedgerPreview,
  ReportPackagePreview,
  SignaturePreview,
  SimulatorState,
  TranscriptTurn,
} from "./types";

const BASE_TIMESTAMP = "2026-06-21T00:00:00.000Z";
const SCRIPTED_CONTROL_REASON =
  "Trust pipeline screening this call deterministically.";
const INITIAL_FALLBACK_REASON =
  "Jane answers every call first and screens it before it reaches Nancy.";

export const JANE_OPENER = "Hello,who is this?";

export const REPORT_PACKAGE_COPY =
  "ScamShield-ready evidence package generated. Demo stub - not submitted to police.";

export const PARENT_OUTCOME_COPY = {
  CONNECT_PARENT: "Nancy's phone now ringing.",
  TAKE_MESSAGE: "Message saved for caregiver review.",
  PASS_WITH_FLAG: "Flagged call passed / message sent with warning.",
  BLOCK_AND_REPORT: "Parent not disturbed. Call blocked.",
} as const;

export const DECISION_LABEL = {
  CONNECT_PARENT: "CONNECTED",
  TAKE_MESSAGE: "MESSAGE TAKEN",
  PASS_WITH_FLAG: "FLAGGED",
  BLOCK_AND_REPORT: "BLOCKED",
} as const;

const scenarioLabels: Record<string, string> = {
  scenario_a_police_mas: "Police/MAS Scam",
  scenario_b_polyclinic: "Legitimate Polyclinic Call",
  scenario_c_ambiguous: "Ambiguous Call",
  scenario_d_family_b_signature: "Family B Signature Match",
  scenario_e_prompt_injection: "Prompt Injection",
};

const protectedNumberForFamily = (familyId: string): string =>
  domainScenarios.find((scenario) => scenario.familyId === familyId)?.toNumber ??
  "+1 650 555 0100";

const relationshipForFamily = (familyId: string): string =>
  familyId === "family_b" ? "son" : "daughter";

export const families: Family[] = domainFamilies.map((family) => ({
  id: family.id,
  label: family.displayName,
  seniorName: family.seniorName,
  caregiverName: family.caregiverName,
  protectedNumber: protectedNumberForFamily(family.id),
  relationship: relationshipForFamily(family.id),
}));

const emptyLedger: LedgerPreview = {
  entryId: "pending",
  previousHash: "sha256:0000000000000000",
  entryHash: "sha256:pending",
  valid: true,
};

const noSignature: SignaturePreview = {
  signatureHash: "not-created",
  status: "none",
  copy: "No scam signature created for this call.",
  familyHits: 0,
};

const getDomainScenario = (scenarioId: string): DomainDemoScenario =>
  domainScenarios.find((scenario) => scenario.id === scenarioId) ??
  domainScenarios[0];

const getDomainFamily = (familyId: string): DomainFamily =>
  domainFamilies.find((family) => family.id === familyId) ?? domainFamilies[0];

export const getFamily = (familyId: FamilyId): Family =>
  families.find((family) => family.id === familyId) ?? families[0];

export const formatDuration = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;

  return `${minutes.toString().padStart(2, "0")}:${remainingSeconds
    .toString()
    .padStart(2, "0")}`;
};

const secondsBetween = (start?: string, end?: string): number => {
  if (!start || !end) {
    return 0;
  }

  return Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
};

const formatTurnTime = (callStartedAt: string | undefined, turnCreatedAt: string): string =>
  formatDuration(secondsBetween(callStartedAt, turnCreatedAt));

const janeOpenerTurn = (callId: string): TranscriptTurn => ({
  id: `${callId}_jane_opener`,
  speaker: "jane",
  text: JANE_OPENER,
  time: "00:00",
  signals: [],
});

const identityLabel = (
  scenario: DomainDemoScenario,
  engineState: CallStoreState,
): string => {
  const identity = engineState.currentRisk?.claimedIdentity;
  const parts = [
    identity?.role,
    identity?.personName,
    identity?.organization ? `from ${identity.organization}` : null,
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(" ") : scenario.callerLabel;
};

const signalMatchesTurn = (event: RiskEvent, turn: DomainTranscriptTurn): boolean =>
  turn.speaker === "caller" &&
  (turn.text.includes(event.evidence) ||
    event.evidence.includes(turn.text.slice(0, Math.min(turn.text.length, 32))));

const janeTurnText = (scenarioId: string, text: string): string => {
  if (text.trim() === JANE_OPENER) {
    return JANE_OPENER;
  }

  if (/interceptor|screening assistant|automated service|ai\b/i.test(text)) {
    return "She's resting right now, but I handle all her appointments and paperwork. You can just tell me.";
  }

  if (scenarioId === "scenario_b_polyclinic") {
    return "Right, thanks. Just to be clear, there is no payment, code, account action, or remote access needed?";
  }

  if (scenarioId === "scenario_c_ambiguous") {
    return "Okay, which clinic are you calling from, and is there a reference number I can write down?";
  }

  return text;
};

const toTranscriptTurns = (
  turns: DomainTranscriptTurn[],
  riskEvents: RiskEvent[],
  callId: string,
  scenarioId: string,
  callStartedAt?: string,
): TranscriptTurn[] => {
  const hasJaneOpener = turns.some(
    (turn) => turn.speaker === "agent" && turn.text.trim() === JANE_OPENER,
  );

  return [
    ...(hasJaneOpener ? [] : [janeOpenerTurn(callId)]),
    ...turns.map((turn) => ({
    id: turn.id,
    speaker: (turn.speaker === "agent" ? "jane" : "caller") as TranscriptTurn["speaker"],
    text: turn.speaker === "agent" ? janeTurnText(scenarioId, turn.text) : turn.text,
    time: formatTurnTime(callStartedAt, turn.createdAt),
    signals: riskEvents
      .filter((event) => signalMatchesTurn(event, turn))
      .map((event) => event.signal),
    })),
  ];
};

const latestLedgerForCall = (
  ledger: LedgerEntry[],
  callId: string | undefined,
): LedgerEntry | undefined =>
  [...ledger].reverse().find((entry) => !callId || entry.callId === callId);

const toLedgerPreview = (
  engineState: CallStoreState,
  callId: string | undefined,
): LedgerPreview => {
  const latestEntry = latestLedgerForCall(engineState.ledger, callId);
  const validation = validateStateLedger(engineState);

  if (!latestEntry) {
    return emptyLedger;
  }

  return {
    entryId: latestEntry.id,
    previousHash: latestEntry.previousHash ?? "sha256:0000000000000000",
    entryHash: latestEntry.entryHash,
    valid: validation.valid,
  };
};

const toReportPreview = (
  engineState: CallStoreState,
  callId: string | undefined,
): ReportPackagePreview | null => {
  const report = [...engineState.reports]
    .reverse()
    .find((item) => !callId || item.ledgerEntryHash || item.callerNumber);

  if (!report || !callId) {
    return null;
  }

  return {
    packageId: `pkg-${callId}`,
    copy: report.dashboardCopy,
    suspectedScamType: report.suspectedScamType,
    requestedAction: report.requestedAction,
    evidenceSnippets: report.evidenceSnippets,
  };
};

const signatureStatus = (
  signature: ScamSignature,
  engineState: CallStoreState,
): SignaturePreview["status"] => {
  const matched = engineState.ledger.some(
    (entry) =>
      entry.eventType === "SIGNATURE_MATCHED" &&
      JSON.stringify(entry.payload).includes(signature.signatureHash),
  );

  return matched ? "matched" : "new";
};

const toSignaturePreview = (engineState: CallStoreState): SignaturePreview => {
  const signature = engineState.signatures.at(-1);

  if (!signature) {
    return noSignature;
  }

  const status = signatureStatus(signature, engineState);

  return {
    signatureHash: signature.signatureHash,
    status,
    copy:
      status === "matched"
        ? "Script matched prior family hits."
        : "New signature extracted for the shared scam-pattern network.",
    familyHits: signature.familyHitCount,
  };
};

const notificationCopy = (
  family: DomainFamily,
  decision: SimulatorState["decision"],
): string => {
  if (decision === "BLOCK_AND_REPORT") {
    return `${family.caregiverName}, Interceptor.ai blocked a suspected scam call. ${family.seniorName} was not disturbed. Evidence package generated.`;
  }

  if (decision === "TAKE_MESSAGE") {
    return `${family.caregiverName}, Interceptor.ai screened a low-risk call and saved a message for review.`;
  }

  if (decision === "PASS_WITH_FLAG") {
    return `${family.caregiverName}, Flagged call passed / message sent with warning. Identity was not fully verified.`;
  }

  if (decision === "CONNECT_PARENT") {
    return `${family.caregiverName}, Interceptor.ai connected a low-risk call to ${family.seniorName}.`;
  }

  return "No caregiver notification has been generated yet.";
};

const toSimulatorState = (
  engineState: CallStoreState,
  selectedFamilyId: FamilyId,
  selectedScenarioId: string,
  muted = false,
): SimulatorState => {
  const activeCall = engineState.activeCallId
    ? engineState.calls[engineState.activeCallId]
    : null;
  const scenario = getDomainScenario(activeCall?.scenarioId ?? selectedScenarioId);
  const family = getDomainFamily(activeCall?.familyId ?? selectedFamilyId);
  const callTranscript = activeCall
    ? engineState.transcript.filter((turn) => turn.callId === activeCall.id)
    : [];
  const callRiskEvents = activeCall
    ? engineState.riskEvents.filter((event) => event.callId === activeCall.id)
    : [];
  const decision = activeCall?.decision ?? null;
  const latestDecision = activeCall
    ? [...engineState.decisions]
        .reverse()
        .find((event) => event.callId === activeCall.id)
    : null;
  const riskSignals =
    engineState.currentRisk?.triggeredSignals.map((signal) => signal.name) ?? [];

  return {
    engineState,
    selectedFamilyId: family.id,
    selectedScenarioId: scenario.id,
    mode: "fallback",
    voiceStatus: "fallback",
    fallbackReason: INITIAL_FALLBACK_REASON,
    callStatus: activeCall?.status ?? "ringing",
    muted,
    decision,
    riskLevel: activeCall?.riskLevel ?? engineState.currentRisk?.riskLevel ?? "LOW",
    riskScore: activeCall?.riskScore ?? engineState.currentRisk?.score ?? 0,
    callId: activeCall?.id ?? `${scenario.id}_call`,
    caller: {
      label: scenario.callerLabel,
      number: scenario.callerNumber,
      claimedIdentity: identityLabel(scenario, engineState),
    },
    durationSeconds:
      activeCall && activeCall.endedAt
        ? secondsBetween(activeCall.startedAt, activeCall.endedAt)
        : callTranscript.length,
    signals: riskSignals,
    transcript: activeCall
      ? toTranscriptTurns(
          callTranscript,
          callRiskEvents,
          activeCall.id,
          scenario.id,
          activeCall.startedAt,
        )
      : [],
    decisionRationale: latestDecision?.reason ?? "Awaiting protected call screening.",
    notificationCopy: notificationCopy(family, decision),
    ledger: toLedgerPreview(engineState, activeCall?.id),
    reportPackage: toReportPreview(engineState, activeCall?.id),
    signature: toSignaturePreview(engineState),
  };
};

const previewForScenario = (scenario: DomainDemoScenario): DemoScenario => {
  const finalState = toSimulatorState(
    runEngineScenario(scenario),
    scenario.familyId,
    scenario.id,
  );

  return {
    id: scenario.id,
    label: scenarioLabels[scenario.id] ?? scenario.title,
    expectedDecision: scenario.expectedDecision,
    callId: finalState.callId,
    caller: finalState.caller,
    durationSeconds: finalState.durationSeconds,
    finalStatus: scenario.expectedStatus,
    riskLevel: finalState.riskLevel,
    riskScore: finalState.riskScore,
    signals: finalState.signals,
    transcript: finalState.transcript,
    decisionRationale: finalState.decisionRationale,
    notificationCopy: finalState.notificationCopy,
    ledger: finalState.ledger,
    reportPackage: finalState.reportPackage,
    signature: finalState.signature,
  };
};

export const demoScenarios: DemoScenario[] = domainScenarios.map(previewForScenario);

export const createInitialSimulatorState = (
  selectedFamilyId: FamilyId = domainFamilies[0].id,
  selectedScenarioId = domainScenarios[0].id,
): SimulatorState =>
  toSimulatorState(createInitialCallState(), selectedFamilyId, selectedScenarioId);

export const selectFamily = (
  state: SimulatorState,
  selectedFamilyId: FamilyId,
): SimulatorState => ({
  ...createInitialSimulatorState(selectedFamilyId, state.selectedScenarioId),
  muted: state.muted,
});

export const selectScenario = (
  state: SimulatorState,
  selectedScenarioId: string,
): SimulatorState => ({
  ...createInitialSimulatorState(state.selectedFamilyId, selectedScenarioId),
  muted: state.muted,
});

const timestampForControlStep = (step: number): string => {
  const date = new Date(BASE_TIMESTAMP);
  date.setUTCSeconds(date.getUTCSeconds() + step);
  return date.toISOString();
};

const asScriptedControlState = (
  engineState: CallStoreState,
  selectedFamilyId: FamilyId,
  selectedScenarioId: string,
  muted: boolean,
): SimulatorState => ({
  ...toSimulatorState(engineState, selectedFamilyId, selectedScenarioId, muted),
  mode: "scripted",
  voiceStatus: "idle",
  fallbackReason: SCRIPTED_CONTROL_REASON,
});

const startScenarioEngine = (scenario: DomainDemoScenario): CallStoreState =>
  callStoreReducer(createInitialCallState(), {
    type: "START_SCENARIO",
    scenario,
    now: BASE_TIMESTAMP,
  });

export const startScenarioById = (
  state: SimulatorState,
  scenarioId: string,
): SimulatorState => {
  const scenario = getDomainScenario(scenarioId);

  return asScriptedControlState(
    startScenarioEngine(scenario),
    scenario.familyId,
    scenario.id,
    state.muted,
  );
};

export const runScenarioById = (
  state: SimulatorState,
  scenarioId: string,
): SimulatorState => {
  const scenario = getDomainScenario(scenarioId);

  return asScriptedControlState(
    runEngineScenario(scenario),
    scenario.familyId,
    scenario.id,
    state.muted,
  );
};

export const injectCallerTurn = (
  state: SimulatorState,
  scenarioId: string,
  callerTurnIndex: number,
): SimulatorState => {
  const scenario = getDomainScenario(scenarioId);
  const callerTurns = scenario.turns.filter((turn) => turn.speaker === "caller");
  const turn = callerTurns[callerTurnIndex];

  if (!turn) {
    return state;
  }

  const activeCall = state.engineState.activeCallId
    ? state.engineState.calls[state.engineState.activeCallId]
    : null;
  const startedState =
    activeCall?.scenarioId === scenario.id ? state.engineState : startScenarioEngine(scenario);
  const nextState = callStoreReducer(startedState, {
    type: "INJECT_TURN",
    turn,
    now: timestampForControlStep(startedState.eventSeq + 1),
    completeCall: callerTurnIndex === callerTurns.length - 1,
  });

  return asScriptedControlState(nextState, scenario.familyId, scenario.id, state.muted);
};

export const runScenario = (state: SimulatorState): SimulatorState => {
  const scenario = getDomainScenario(state.selectedScenarioId);

  return toSimulatorState(
    runEngineScenario(scenario),
    scenario.familyId,
    scenario.id,
    state.muted,
  );
};

export const markVoiceConnecting = (state: SimulatorState): SimulatorState => ({
  ...state,
  callStatus: "screening",
  mode: "voice",
  voiceStatus: "connecting",
  fallbackReason: "Requesting microphone permission and a Jane browser voice session.",
});

export const markVoiceConnected = (state: SimulatorState): SimulatorState => ({
  ...state,
  callStatus: "screening",
  mode: "voice",
  voiceStatus: "connected",
  transcript:
    state.transcript.length > 0
      ? state.transcript
      : [janeOpenerTurn(state.callId)],
  fallbackReason:
    "Browser voice mode connected. Jane answers as Nancy's protective relative.",
});

export const runScriptedFallback = (
  state: SimulatorState,
  reason: string,
): SimulatorState => ({
  ...runScenario(state),
  mode: "fallback",
  voiceStatus: "fallback",
  fallbackReason: reason,
});

export const endCall = (state: SimulatorState): SimulatorState => ({
  ...state,
  callStatus: "ended",
  durationSeconds: state.durationSeconds || 1,
  decisionRationale: "Screening session ended from the simulator controls.",
});

export const declineCall = (state: SimulatorState): SimulatorState => ({
  ...state,
  callStatus: "ended",
  durationSeconds: 0,
  decision: null,
  transcript: [],
  decisionRationale: "Call declined before Nancy was exposed.",
});

export const toggleMute = (state: SimulatorState): SimulatorState => ({
  ...state,
  muted: !state.muted,
});

export const tamperLedger = (state: SimulatorState): SimulatorState => {
  const firstEntry = state.engineState.ledger[0];

  if (!firstEntry) {
    return state;
  }

  return toSimulatorState(
    callStoreReducer(state.engineState, {
      type: "TAMPER_LEDGER_PAYLOAD",
      entryId: firstEntry.id,
      field: "riskScore",
      value: 999,
    }),
    state.selectedFamilyId,
    state.selectedScenarioId,
    state.muted,
  );
};
