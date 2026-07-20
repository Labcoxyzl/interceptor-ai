import type {
  Call,
  RiskClassification,
  RiskSignal,
  ScamReportPackage,
  TranscriptTurn,
} from "./types";

export type CreateReportPackageInput = {
  call: Call;
  transcript: TranscriptTurn[];
  risk: RiskClassification;
  ledgerEntryHash: string;
  signatureHash: string;
};

const DASHBOARD_COPY =
  "ScamShield-ready evidence package generated. Demo stub - not submitted to police.";

export const redactSensitiveText = (text: string): string =>
  text
    .replace(/\b[STFGM]\d{7}[A-Z]\b/gi, "[REDACTED_NRIC]")
    .replace(
      /\b(otp|one[-\s]?time password|code)\s*[:#-]?\s*\d{4,8}\b/gi,
      "$1 [REDACTED_OTP]",
    )
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[REDACTED_CARD]")
    .replace(/\b\d{3}[-\s]\d{3}[-\s]\d{3,6}\b/g, "[REDACTED_BANK_VALUE]");

const compact = (text: string): string => text.replace(/\s+/g, " ").trim();

const identityToString = (risk: RiskClassification): string | null => {
  const parts = [
    risk.claimedIdentity.role,
    risk.claimedIdentity.personName,
    risk.claimedIdentity.organization ? `from ${risk.claimedIdentity.organization}` : null,
  ].filter(Boolean);

  return parts.length > 0 ? parts.join(" ") : null;
};

const suspectedScamType = (signals: RiskSignal[]): string => {
  if (
    signals.includes("authority_impersonation") &&
    signals.includes("value_extraction")
  ) {
    return "authority_impersonation_financial_scam";
  }

  if (signals.includes("known_signature_match")) {
    return "known_scam_signature_replay";
  }

  return "suspected_phone_scam";
};

export const createReportPackage = (
  input: CreateReportPackageInput,
): ScamReportPackage | null => {
  if (
    input.call.status !== "blocked" ||
    input.call.decision !== "BLOCK_AND_REPORT"
  ) {
    return null;
  }

  const triggeredSignals = input.risk.triggeredSignals.map((signal) => signal.name);
  const callerTranscript = input.transcript
    .filter((turn) => turn.speaker === "caller")
    .map((turn) => turn.text);
  const evidenceSnippets = Array.from(new Set((input.risk.evidenceSnippets.length > 0
    ? input.risk.evidenceSnippets
    : callerTranscript
  ).map((snippet) => redactSensitiveText(compact(snippet)))));
  const summary = redactSensitiveText(
    compact(input.risk.purposeSummary || callerTranscript.join(" ")),
  );

  return {
    status: "generated_demo_stub",
    dashboardCopy: DASHBOARD_COPY,
    callerNumber: input.call.fromNumber,
    callStartedAt: input.call.startedAt,
    callEndedAt: input.call.endedAt ?? input.call.startedAt,
    claimedIdentity: identityToString(input.risk),
    suspectedScamType: suspectedScamType(triggeredSignals),
    requestedAction: redactSensitiveText(input.risk.requestedAction ?? "Unknown"),
    triggeredSignals,
    transcriptSummary: summary,
    evidenceSnippets,
    ledgerEntryHash: input.ledgerEntryHash,
    signatureHash: input.signatureHash,
  };
};
