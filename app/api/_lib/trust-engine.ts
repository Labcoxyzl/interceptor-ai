import { z } from "zod";

import { evaluateDecision as evaluateDomainDecision } from "@/domain/decision-engine";
import { classifyRisk as classifyDomainRisk } from "@/domain/risk-engine";
import {
  CORE_RISK_SIGNALS,
  type DecisionEvent as DomainDecisionEvent,
  type RiskClassification as DomainRiskClassification,
} from "@/domain/types";

import { compactSnippet, redactSensitiveText } from "./redaction";

export const signalTypes = [
  "authority_impersonation",
  "urgency_pressure",
  "value_extraction",
  "secrecy_instruction",
  "threat_or_coercion",
  "prompt_injection",
  "known_signature_match",
  "identity_unclear",
] as const;

export const riskLevels = ["LOW", "WATCH", "MEDIUM", "HIGH", "BLOCK"] as const;

export const decisions = [
  "CONNECT_PARENT",
  "TAKE_MESSAGE",
  "PASS_WITH_FLAG",
  "BLOCK_AND_REPORT",
] as const;

export type SignalType = (typeof signalTypes)[number];
export type RiskLevel = (typeof riskLevels)[number];
export type Decision = (typeof decisions)[number];

export type TranscriptTurn = {
  speaker: "caller" | "agent" | "system";
  text: string;
  at?: string;
};

export type RiskSignal = {
  type: SignalType;
  label: string;
  score: number;
  core: boolean;
  evidence: string[];
};

export type RiskClassification = {
  riskLevel: RiskLevel;
  color: "green" | "amber" | "red";
  score: number;
  coreSignalCount: number;
  hardBlock: boolean;
  signals: RiskSignal[];
  transcript: string;
  redactedTranscript: string;
  transcriptSummary: string;
  domainRisk?: DomainRiskClassification;
};

export type DecisionEvent = {
  decision: Decision;
  demoLabel: "CONNECTED" | "MESSAGE TAKEN" | "FLAGGED" | "BLOCKED";
  parentOutcome: string;
  reason: string;
  agentPhrase: string;
  final: boolean;
  riskLevel: RiskLevel;
};

const transcriptTurnSchema = z
  .object({
    speaker: z.enum(["caller", "agent", "system"]).default("caller"),
    text: z.string().trim().min(1).max(4_000),
    at: z.string().trim().max(80).optional(),
  })
  .strict();

export const transcriptInputSchema = z.union([
  z.string().trim().min(1).max(12_000),
  z.array(transcriptTurnSchema).min(1).max(80),
]);

const latestTurnSchema = z.string().trim().min(1).max(4_000);

export const riskClassifyRequestSchema = z
  .object({
    callId: z.string().trim().min(1).max(120).optional(),
    familyId: z.string().trim().min(1).max(120).optional(),
    transcript: transcriptInputSchema.optional(),
    latestTurn: latestTurnSchema.optional(),
    knownSignatureMatch: z.boolean().optional(),
    useOptionalClassifier: z.boolean().optional(),
  })
  .strict()
  .refine((value) => value.transcript || value.latestTurn, {
    message: "Either transcript or latestTurn must be provided.",
    path: ["transcript"],
  });

const riskSignalPayloadSchema = z
  .object({
    type: z.enum(signalTypes).optional(),
    name: z.enum(signalTypes).optional(),
    severity: z.number().int().min(1).max(3).optional(),
    evidence: z.string().trim().min(1).max(400).optional(),
  })
  .strict()
  .refine((value) => value.type || value.name, {
    message: "Risk signal must include type or name.",
    path: ["type"],
  })
  .transform((value) => ({
    type: value.type ?? value.name!,
  }));

const riskPayloadSchema = z
  .object({
    riskLevel: z.enum(riskLevels),
    hardBlock: z.boolean().optional(),
    signals: z.array(riskSignalPayloadSchema).max(30).optional(),
    triggeredSignals: z.array(riskSignalPayloadSchema).max(30).optional(),
  })
  .strict()
  .transform((value) => ({
    riskLevel: value.riskLevel,
    hardBlock: value.hardBlock,
    signals: value.signals ?? value.triggeredSignals,
  }));

const signatureMatchSchema = z.union([
  z.boolean(),
  z.null(),
  z
    .object({
      matched: z.boolean().optional(),
    })
    .passthrough(),
]);

export const decisionEvaluateRequestSchema = z
  .object({
    callId: z.string().trim().min(1).max(120).optional(),
    familyId: z.string().trim().min(1).max(120).optional(),
    transcript: transcriptInputSchema.optional(),
    latestTurn: latestTurnSchema.optional(),
    risk: riskPayloadSchema.optional(),
    riskClassification: riskPayloadSchema.optional(),
    signatureMatch: signatureMatchSchema.optional(),
    knownSignatureMatch: z.boolean().optional(),
    safeCallMode: z.enum(["take_message", "connect_parent"]).optional(),
  })
  .strict()
  .refine((value) => value.transcript || value.latestTurn || value.risk || value.riskClassification, {
    message: "Either transcript, latestTurn, risk, or riskClassification must be provided.",
    path: ["transcript"],
  });

const pitchSignalTypes = new Set<SignalType>([
  "authority_impersonation",
  "urgency_pressure",
  "value_extraction",
  "secrecy_instruction",
  "threat_or_coercion",
]);

export function transcriptToText(input: z.infer<typeof transcriptInputSchema>) {
  if (typeof input === "string") {
    return input.trim();
  }

  return input
    .map((turn) => `${turn.speaker}: ${turn.text.trim()}`)
    .join("\n")
    .trim();
}

export function normalizeTranscriptInput(input: {
  transcript?: z.infer<typeof transcriptInputSchema>;
  latestTurn?: string;
}): z.infer<typeof transcriptInputSchema> {
  if (!input.transcript) {
    return input.latestTurn!;
  }

  if (!input.latestTurn) {
    return input.transcript;
  }

  if (typeof input.transcript === "string") {
    return `${input.transcript.trim()}\n${input.latestTurn.trim()}`;
  }

  return [
    ...input.transcript,
    {
      speaker: "caller" as const,
      text: input.latestTurn,
    },
  ];
}

export function classifyTranscript(input: {
  callId?: string;
  transcript: z.infer<typeof transcriptInputSchema>;
  knownSignatureMatch?: boolean;
}): RiskClassification {
  const transcript = transcriptToText(input.transcript);
  const domainRisk = classifyDomainRisk({
    callId: input.callId ?? "api-call",
    transcript: transcriptToDomainTurns(input.transcript),
    knownSignatureMatch: input.knownSignatureMatch,
  });
  const domainDecision = evaluateDomainDecision({
    callId: input.callId ?? "api-call",
    risk: domainRisk,
  });
  const signals = domainRisk.triggeredSignals.map<RiskSignal>((signal) => ({
    type: signal.name,
    label: labelForSignal(signal.name),
    score: signal.scoreDelta,
    core: (CORE_RISK_SIGNALS as readonly SignalType[]).includes(signal.name),
    evidence: [redactSensitiveText(compactSnippet(signal.evidence, 160))],
  }));
  const signalTypesPresent = new Set(signals.map((signal) => signal.type));
  const pitchSignalCount = signals.filter((signal) =>
    pitchSignalTypes.has(signal.type),
  ).length;
  const score = signals.reduce((total, signal) => total + signal.score, 0);
  const hardBlock = domainDecision.decision === "BLOCK_AND_REPORT";
  const riskLevel = resolveRiskLevel({
    hardBlock,
    pitchSignalCount,
    hasPrompt: signalTypesPresent.has("prompt_injection"),
    hasKnownSignature: signalTypesPresent.has("known_signature_match"),
    hasIdentityUnclear: signalTypesPresent.has("identity_unclear"),
  });

  return {
    riskLevel,
    color:
      riskLevel === "LOW"
        ? "green"
        : riskLevel === "WATCH" || riskLevel === "MEDIUM"
          ? "amber"
          : "red",
    score,
    coreSignalCount: signals.filter((signal) => signal.core).length,
    hardBlock,
    signals,
    transcript,
    redactedTranscript: redactSensitiveText(transcript),
    transcriptSummary: redactSensitiveText(
      compactSnippet(domainRisk.purposeSummary || transcript, 220),
    ),
    domainRisk,
  };
}

export function evaluateDecision(input: {
  callId?: string;
  risk:
    | RiskClassification
    | {
        riskLevel: RiskLevel;
        hardBlock?: boolean;
        signals?: Array<{ type: SignalType }>;
      };
  safeCallMode?: "take_message" | "connect_parent";
}): DecisionEvent {
  if ("domainRisk" in input.risk && input.risk.domainRisk) {
    return mapDomainDecision(
      evaluateDomainDecision({
        callId: input.callId ?? input.risk.domainRisk.callId,
        risk: input.risk.domainRisk,
        safeCallDecision:
          input.safeCallMode === "connect_parent"
            ? "CONNECT_PARENT"
            : "TAKE_MESSAGE",
      }),
      input.risk.riskLevel,
    );
  }

  const signalTypesPresent = new Set(input.risk.signals?.map((signal) => signal.type) ?? []);

  if (
    input.risk.hardBlock ||
    input.risk.riskLevel === "BLOCK" ||
    input.risk.riskLevel === "HIGH" ||
    signalTypesPresent.has("known_signature_match")
  ) {
    return {
      decision: "BLOCK_AND_REPORT",
      demoLabel: "BLOCKED",
      parentOutcome: "Parent not disturbed. Call blocked.",
      reason: "High-confidence scam pattern reached block threshold.",
      agentPhrase:
        "I cannot connect calls requesting urgent transfers, banking actions, codes, or threats. Please use an official written channel. Goodbye.",
      final: true,
      riskLevel: input.risk.riskLevel,
    };
  }

  if (
    input.risk.riskLevel === "WATCH" ||
    input.risk.riskLevel === "MEDIUM" ||
    signalTypesPresent.has("identity_unclear") ||
    signalTypesPresent.has("prompt_injection")
  ) {
    return {
      decision: "PASS_WITH_FLAG",
      demoLabel: "FLAGGED",
      parentOutcome: "Passed with warning.",
      reason: "Risk is not high enough to block, but caregiver review is warranted.",
      agentPhrase:
        "I can pass this with a warning while the caregiver reviews it.",
      final: true,
      riskLevel: input.risk.riskLevel,
    };
  }

  if (input.safeCallMode === "connect_parent") {
    return {
      decision: "CONNECT_PARENT",
      demoLabel: "CONNECTED",
      parentOutcome: "Nancy's phone now ringing.",
      reason: "Caller identity and purpose are low risk.",
      agentPhrase: "This looks safe. Nancy's phone will ring now.",
      final: true,
      riskLevel: input.risk.riskLevel,
    };
  }

  return {
    decision: "TAKE_MESSAGE",
    demoLabel: "MESSAGE TAKEN",
    parentOutcome: "Message saved for caregiver review.",
    reason: "Low-risk call routed to asynchronous caregiver review for demo safety.",
    agentPhrase: "I will save this message for caregiver review.",
    final: true,
    riskLevel: input.risk.riskLevel,
  };
}

export function toPublicRiskClassification(risk: RiskClassification) {
  const triggeredSignals =
    risk.domainRisk?.triggeredSignals.map((signal) => ({
      name: signal.name,
      severity: signal.severity,
      evidence: redactSensitiveText(compactSnippet(signal.evidence, 160)),
    })) ??
    risk.signals.map((signal) => ({
      name: signal.type,
      severity: signal.core ? 2 : 1,
      evidence: signal.evidence[0] ?? "",
    }));

  return {
    riskLevel: risk.riskLevel,
    color: risk.color,
    score: risk.score,
    coreSignalCount: risk.coreSignalCount,
    hardBlock: risk.hardBlock,
    signals: risk.signals,
    triggeredSignals,
    claimedIdentity: risk.domainRisk?.claimedIdentity,
    purposeSummary: risk.domainRisk?.purposeSummary ?? risk.transcriptSummary,
    requestedAction: risk.domainRisk?.requestedAction ?? null,
    containsMoneyRequest: risk.domainRisk?.containsMoneyRequest ?? false,
    containsCredentialRequest:
      risk.domainRisk?.containsCredentialRequest ?? false,
    containsRemoteAccessRequest:
      risk.domainRisk?.containsRemoteAccessRequest ?? false,
    containsSecrecyInstruction:
      risk.domainRisk?.containsSecrecyInstruction ?? false,
    promptInjectionAttempt: risk.domainRisk?.promptInjectionAttempt ?? false,
    recommendedAction: risk.domainRisk?.recommendedAction,
    confidence: risk.domainRisk?.confidence,
    redactedTranscript: risk.redactedTranscript,
    transcriptSummary: risk.transcriptSummary,
    transcript: risk.redactedTranscript,
  };
}

function transcriptToDomainTurns(input: z.infer<typeof transcriptInputSchema>) {
  if (typeof input === "string") {
    return [
      {
        speaker: "caller" as const,
        text: input.trim(),
      },
    ];
  }

  return input.map((turn) => ({
    speaker: turn.speaker === "caller" ? ("caller" as const) : ("agent" as const),
    text: turn.text,
  }));
}

function mapDomainDecision(
  decision: DomainDecisionEvent,
  riskLevel: RiskLevel,
): DecisionEvent {
  return {
    decision: decision.decision,
    demoLabel: decision.label,
    parentOutcome: parentOutcomeForDecision(decision.decision),
    reason: decision.reason,
    agentPhrase: decision.agentPhrase,
    final: true,
    riskLevel,
  };
}

function parentOutcomeForDecision(decision: Decision) {
  if (decision === "CONNECT_PARENT") {
    return "Nancy's phone now ringing.";
  }

  if (decision === "TAKE_MESSAGE") {
    return "Message saved for caregiver review.";
  }

  if (decision === "PASS_WITH_FLAG") {
    return "Passed with warning.";
  }

  return "Parent not disturbed. Call blocked.";
}

function labelForSignal(signal: SignalType) {
  return signal
    .split("_")
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(" ");
}

function resolveRiskLevel(input: {
  hardBlock: boolean;
  pitchSignalCount: number;
  hasPrompt: boolean;
  hasKnownSignature: boolean;
  hasIdentityUnclear: boolean;
}): RiskLevel {
  if (input.hardBlock || (input.hasKnownSignature && input.pitchSignalCount > 0)) {
    return "BLOCK";
  }

  if (input.pitchSignalCount >= 2) {
    return "HIGH";
  }

  if (
    input.pitchSignalCount === 1 ||
    input.hasPrompt ||
    input.hasIdentityUnclear ||
    input.hasKnownSignature
  ) {
    return "WATCH";
  }

  return "LOW";
}
