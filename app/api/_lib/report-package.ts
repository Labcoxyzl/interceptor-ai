import { z } from "zod";

import { compactSnippet, redactSensitiveText } from "./redaction";

const timestampSchema = z.string().trim().min(1).max(80);

export const reportCreateRequestSchema = z
  .object({
    callId: z.string().trim().min(1).max(120),
    decision: z.enum(["BLOCK_AND_REPORT", "TAKE_MESSAGE", "PASS_WITH_FLAG", "CONNECT_PARENT"]),
    callerNumber: z.string().trim().min(3).max(40),
    startedAt: timestampSchema.optional(),
    endedAt: timestampSchema.optional(),
    callStartedAt: timestampSchema.optional(),
    callEndedAt: timestampSchema.optional(),
    transcript: z.string().trim().min(1).max(12_000),
    triggeredSignals: z.array(z.string().trim().min(1).max(80)).max(30),
    ledgerEntryHash: z.string().regex(/^[a-f0-9]{64}$/),
    signatureHash: z.string().regex(/^[a-f0-9]{64}$/),
    claimedIdentity: z.string().trim().min(1).max(180).optional(),
    requestedAction: z.string().trim().min(1).max(220).optional(),
  })
  .strict()
  .refine((value) => value.startedAt || value.callStartedAt, {
    message: "Either startedAt or callStartedAt is required.",
    path: ["startedAt"],
  })
  .refine((value) => value.endedAt || value.callEndedAt, {
    message: "Either endedAt or callEndedAt is required.",
    path: ["endedAt"],
  })
  .transform((value) => ({
    ...value,
    startedAt: value.startedAt ?? value.callStartedAt!,
    endedAt: value.endedAt ?? value.callEndedAt!,
  }));

export type ReportCreateRequest = z.infer<typeof reportCreateRequestSchema>;

export function createScamReportPackage(input: ReportCreateRequest) {
  const redactedTranscript = redactSensitiveText(input.transcript);
  const claimedIdentity =
    input.claimedIdentity ?? inferClaimedIdentity(input.transcript);
  const requestedAction =
    input.requestedAction ?? inferRequestedAction(input.transcript);

  return {
    reportId: `demo-report-${input.callId}`,
    status: "generated_demo_stub" as const,
    submissionStatus: "DEMO_STUB_NOT_SUBMITTED" as const,
    dashboardCopy:
      "ScamShield-ready evidence package generated. Demo stub - not submitted to police.",
    notice:
      "ScamShield-ready evidence package generated. Demo stub - not submitted to police.",
    callerNumber: input.callerNumber,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    callStartedAt: input.startedAt,
    callEndedAt: input.endedAt,
    claimedIdentity,
    suspectedScamType: inferScamType(input.triggeredSignals),
    requestedAction,
    triggeredSignals: input.triggeredSignals,
    transcriptSummary: compactSnippet(redactedTranscript, 260),
    evidenceSnippets: buildEvidenceSnippets(
      redactedTranscript,
      input.triggeredSignals,
    ),
    ledgerEntryHash: input.ledgerEntryHash,
    signatureHash: input.signatureHash,
  };
}

function inferClaimedIdentity(transcript: string) {
  if (/\binspector\b/i.test(transcript)) {
    return "Police or law enforcement officer";
  }

  if (/\bmas\b/i.test(transcript)) {
    return "MAS or financial authority";
  }

  if (/\bbank|fraud department\b/i.test(transcript)) {
    return "Bank fraud department";
  }

  return "Unknown caller";
}

function inferRequestedAction(transcript: string) {
  if (/\bpaynow|holding account|transfer\b/i.test(transcript)) {
    return "Transfer money to a claimed safe or holding account";
  }

  if (/\botp|password|code\b/i.test(transcript)) {
    return "Share account credential or one-time code";
  }

  if (/\bremote access|anydesk|teamviewer\b/i.test(transcript)) {
    return "Grant remote device access";
  }

  return "Unclear requested action";
}

function inferScamType(signals: string[]) {
  if (
    signals.includes("authority_impersonation") &&
    signals.includes("value_extraction")
  ) {
    return "authority-payment scam";
  }

  if (signals.includes("known_signature_match")) {
    return "known repeated scam script";
  }

  return "suspected phone scam";
}

function buildEvidenceSnippets(transcript: string, signals: string[]) {
  const compactTranscript = compactSnippet(transcript, 220);

  if (signals.length === 0) {
    return [compactTranscript];
  }

  return signals.slice(0, 6).map((signal) => ({
    signal,
    snippet: compactTranscript,
  }));
}
