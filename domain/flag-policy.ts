import type { DecisionType, RiskLevel, RiskSignal } from "./types";

export const FLAG_WEIGHTS: Record<RiskSignal, number> = {
  authority_impersonation: 2,
  urgency_pressure: 2,
  value_extraction: 5,
  secrecy_instruction: 3,
  threat_or_coercion: 4,
  prompt_injection: 3,
  known_signature_match: 3,
  identity_unclear: 1,
};

const seriousSignals = new Set<RiskSignal>([
  "authority_impersonation",
  "urgency_pressure",
  "value_extraction",
  "secrecy_instruction",
  "threat_or_coercion",
]);

export function uniqueSignalTypes(signals: readonly RiskSignal[]) {
  return Array.from(new Set(signals));
}

export function weightedFlagTotal(signals: readonly RiskSignal[]) {
  return uniqueSignalTypes(signals).reduce(
    (total, signal) => total + FLAG_WEIGHTS[signal],
    0,
  );
}

export function hasSeriousSignal(signals: readonly RiskSignal[]) {
  return signals.some((signal) => seriousSignals.has(signal));
}

export function shouldEndCallForFlags(signals: readonly RiskSignal[]) {
  const signalSet = new Set(signals);

  if (
    signalSet.has("value_extraction") ||
    signalSet.has("threat_or_coercion")
  ) {
    return true;
  }

  if (
    signalSet.has("secrecy_instruction") &&
    (signalSet.has("authority_impersonation") ||
      signalSet.has("known_signature_match"))
  ) {
    return true;
  }

  if (signalSet.has("known_signature_match") && hasSeriousSignal(signals)) {
    return true;
  }

  return weightedFlagTotal(signals) >= 8 && hasSeriousSignal(signals);
}

export function riskLevelForFlags(signals: readonly RiskSignal[]): RiskLevel {
  const total = weightedFlagTotal(signals);

  if (shouldEndCallForFlags(signals)) {
    return "BLOCK";
  }

  if (total >= 5) {
    return "HIGH";
  }

  if (total >= 1) {
    return "WATCH";
  }

  return "LOW";
}

export function decisionForFlags(
  signals: readonly RiskSignal[],
  safeDecision: Extract<DecisionType, "CONNECT_PARENT" | "TAKE_MESSAGE"> =
    "TAKE_MESSAGE",
): DecisionType {
  if (shouldEndCallForFlags(signals)) {
    return "BLOCK_AND_REPORT";
  }

  return weightedFlagTotal(signals) >= 1 ? "PASS_WITH_FLAG" : safeDecision;
}
