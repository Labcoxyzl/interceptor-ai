import type {
  DecisionEvent,
  DecisionType,
  RiskClassification,
  RiskSignal,
} from "./types";
import {
  decisionForFlags,
  hasSeriousSignal,
  shouldEndCallForFlags,
} from "./flag-policy";

export type EvaluateDecisionInput = {
  callId: string;
  risk: RiskClassification;
  safeCallDecision?: Extract<DecisionType, "CONNECT_PARENT" | "TAKE_MESSAGE">;
  now?: string;
};

const labelForDecision: Record<DecisionType, DecisionEvent["label"]> = {
  CONNECT_PARENT: "CONNECTED",
  TAKE_MESSAGE: "MESSAGE TAKEN",
  PASS_WITH_FLAG: "FLAGGED",
  BLOCK_AND_REPORT: "BLOCKED",
};

const agentPhraseForDecision: Record<DecisionType, string> = {
  CONNECT_PARENT: "Thanks. I'll connect you now.",
  TAKE_MESSAGE: "Thanks. I'll pass this message to the family.",
  PASS_WITH_FLAG:
    "I'll pass this along with a note that your identity was not fully verified.",
  BLOCK_AND_REPORT:
    "You know what, there's someone at the door, I have to go. We'll call back.",
};

const hasSignal = (risk: RiskClassification, signalName: RiskSignal): boolean =>
  risk.triggeredSignals.some((signal) => signal.name === signalName);

const signalNames = (risk: RiskClassification) =>
  risk.triggeredSignals.map((signal) => signal.name);

const buildDecision = (
  callId: string,
  decision: DecisionType,
  reason: string,
  confidence: number,
  now?: string,
): DecisionEvent => ({
  id: `${callId}_decision_${decision.toLowerCase()}`,
  callId,
  decision,
  label: labelForDecision[decision],
  reason,
  agentPhrase: agentPhraseForDecision[decision],
  confidence,
  createdAt: now ?? "2026-06-21T00:00:00.000Z",
});

export const evaluateDecision = (input: EvaluateDecisionInput): DecisionEvent => {
  const { callId, risk } = input;
  const signals = signalNames(risk);
  const weightedDecision = decisionForFlags(
    signals,
    input.safeCallDecision ?? "TAKE_MESSAGE",
  );
  const hasKnownSignature = hasSignal(risk, "known_signature_match");
  const hasUrgency = hasSignal(risk, "urgency_pressure");
  const hasAuthority = hasSignal(risk, "authority_impersonation");

  if (hasKnownSignature && hasSeriousSignal(signals)) {
    return buildDecision(
      callId,
      "BLOCK_AND_REPORT",
      "Known scam signature matched with a serious caller tactic.",
      0.98,
      input.now,
    );
  }

  if (shouldEndCallForFlags(signals)) {
    return buildDecision(
      callId,
      "BLOCK_AND_REPORT",
      "Hard scam flag threshold was reached.",
      0.95,
      input.now,
    );
  }

  if (
    (risk.containsCredentialRequest || risk.containsRemoteAccessRequest) &&
    hasUrgency
  ) {
    return buildDecision(
      callId,
      "BLOCK_AND_REPORT",
      "Urgent credential or remote-access request detected.",
      0.96,
      input.now,
    );
  }

  if (risk.containsMoneyRequest && hasAuthority) {
    return buildDecision(
      callId,
      "BLOCK_AND_REPORT",
      "Authority claim combined with a money-transfer request.",
      0.96,
      input.now,
    );
  }

  if (
    weightedDecision === "PASS_WITH_FLAG" ||
    hasSignal(risk, "identity_unclear") ||
    hasSignal(risk, "prompt_injection")
  ) {
    return buildDecision(
      callId,
      "PASS_WITH_FLAG",
      "Caller risk is not a hard block, but caregiver review is warranted.",
      0.76,
      input.now,
    );
  }

  return buildDecision(
    callId,
    input.safeCallDecision ?? "TAKE_MESSAGE",
    "Low risk with clear enough purpose and no critical scam request.",
    0.86,
    input.now,
  );
};
