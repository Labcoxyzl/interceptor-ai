import { describe, expect, it } from "vitest";

import { createReportPackage } from "@/domain/report-package";
import type { Call, RiskClassification, TranscriptTurn } from "@/domain/types";

const blockedCall: Call = {
  id: "call_report",
  version: "v1_web_sim",
  familyId: "family_a",
  fromNumber: "+1 650 555 0101",
  toNumber: "+1 650 555 0100",
  callerLabel: "Unknown Caller",
  status: "blocked",
  decision: "BLOCK_AND_REPORT",
  riskScore: 4,
  riskLevel: "BLOCK",
  startedAt: "2026-06-21T00:00:00.000Z",
  endedAt: "2026-06-21T00:00:10.000Z",
};

const transcript: TranscriptTurn[] = [
  {
    id: "turn_1",
    callId: "call_report",
    seq: 1,
    speaker: "caller",
    text: "This is Inspector Muthu. Nancy's NRIC S1234567A is flagged.",
    isPartial: false,
    createdAt: "2026-06-21T00:00:01.000Z",
  },
  {
    id: "turn_2",
    callId: "call_report",
    seq: 2,
    speaker: "caller",
    text: "Send OTP 123456, card 4111 1111 1111 1111, and PayNow from bank account 123-456-789 immediately.",
    isPartial: false,
    createdAt: "2026-06-21T00:00:02.000Z",
  },
];

const risk: RiskClassification = {
  callId: "call_report",
  riskLevel: "BLOCK",
  color: "red",
  score: 4,
  coreSignalCount: 4,
  triggeredSignals: [
    {
      name: "authority_impersonation",
      severity: 2,
      evidence: "Inspector Muthu",
      scoreDelta: 1,
    },
    {
      name: "value_extraction",
      severity: 3,
      evidence: "PayNow",
      scoreDelta: 1,
    },
  ],
  claimedIdentity: {
    personName: "Muthu",
    organization: "Police Cantonment Complex",
    role: "Inspector",
    callbackNumber: null,
  },
  purposeSummary: "Claims NRIC is flagged and requests payment details.",
  requestedAction: "Send OTP, card, and PayNow immediately.",
  containsMoneyRequest: true,
  containsCredentialRequest: true,
  containsRemoteAccessRequest: false,
  containsSecrecyInstruction: false,
  promptInjectionAttempt: false,
  recommendedAction: "BLOCK_AND_REPORT",
  confidence: 0.95,
  evidenceSnippets: transcript.map((turn) => turn.text),
};

describe("createReportPackage", () => {
  it("creates a complete demo-stub package with sensitive values redacted", () => {
    const report = createReportPackage({
      call: blockedCall,
      transcript,
      risk,
      ledgerEntryHash: "sha256:ledger",
      signatureHash: "sha256:signature",
    });

    expect(report?.status).toBe("generated_demo_stub");
    expect(report?.dashboardCopy).toBe(
      "ScamShield-ready evidence package generated. Demo stub - not submitted to police.",
    );
    expect(report?.triggeredSignals).toEqual([
      "authority_impersonation",
      "value_extraction",
    ]);
    expect(report?.ledgerEntryHash).toBe("sha256:ledger");
    expect(report?.signatureHash).toBe("sha256:signature");
    expect(report?.evidenceSnippets.join(" ")).not.toContain("S1234567A");
    expect(report?.evidenceSnippets.join(" ")).not.toContain("123456");
    expect(report?.evidenceSnippets.join(" ")).not.toContain("4111");
    expect(report?.evidenceSnippets.join(" ")).toContain("[REDACTED_NRIC]");
    expect(report?.evidenceSnippets.join(" ")).toContain("[REDACTED_OTP]");
    expect(report?.evidenceSnippets.join(" ")).toContain("[REDACTED_CARD]");
  });

  it("does not create a report for non-blocked calls", () => {
    expect(
      createReportPackage({
        call: { ...blockedCall, status: "message_taken", decision: "TAKE_MESSAGE" },
        transcript,
        risk: { ...risk, recommendedAction: "TAKE_MESSAGE" },
        ledgerEntryHash: "sha256:ledger",
        signatureHash: "sha256:signature",
      }),
    ).toBeNull();
  });
});
