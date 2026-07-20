import { describe, expect, it } from "vitest";

import { POST as appendLedger } from "@/app/api/ledger/append/route";
import { POST as createReport } from "@/app/api/report/create/route";
import { POST as upsertSignature } from "@/app/api/signature/upsert/route";
import { jsonRequest, readJson } from "./test-helpers";

describe("POST /api/ledger/append", () => {
  it("creates a deterministic hash-chain entry from validated payloads", async () => {
    const payload = {
      callId: "call-ledger",
      decision: "BLOCK_AND_REPORT",
      riskLevel: "BLOCK",
      transcriptSummary: "Caller requested PayNow to MAS holding account.",
    };

    const first = await appendLedger(
      jsonRequest("/api/ledger/append", {
        previousHash: "GENESIS",
        payload,
      }),
    );
    const second = await appendLedger(
      jsonRequest("/api/ledger/append", {
        previousHash: "GENESIS",
        payload,
      }),
    );
    const firstBody = await readJson(first);
    const secondBody = await readJson(second);
    const firstData = firstBody.data as { entryHash: string };
    const secondData = secondBody.data as { entryHash: string };

    expect(first.status).toBe(200);
    expect(firstBody).toMatchObject({
      success: true,
      data: {
        previousHash: "GENESIS",
        payload,
      },
    });
    expect(firstBody.data).toMatchObject({
      entryHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(firstBody.data).toMatchObject({
      entryHash: secondData.entryHash,
    });
    expect(firstData.entryHash).toBe(secondData.entryHash);
  });

  it("rejects empty ledger payloads", async () => {
    const response = await appendLedger(
      jsonRequest("/api/ledger/append", { payload: {} }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
      },
    });
  });

  it("accepts the PRD callId and eventType request shape", async () => {
    const response = await appendLedger(
      jsonRequest("/api/ledger/append", {
        callId: "call-prd-ledger",
        eventType: "CALL_DECISION",
        payload: {
          decision: "BLOCK_AND_REPORT",
          riskScore: 3,
          triggeredSignals: [
            "authority_impersonation",
            "urgency_pressure",
            "value_extraction",
          ],
        },
      }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        previousHash: "GENESIS",
        entryHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        valid: true,
        payload: {
          callId: "call-prd-ledger",
          eventType: "CALL_DECISION",
          decision: "BLOCK_AND_REPORT",
        },
      },
    });
  });
});

describe("POST /api/report/create", () => {
  it("generates a ScamShield-ready demo package only for blocked calls", async () => {
    const response = await createReport(
      jsonRequest("/api/report/create", {
        callId: "call-report",
        decision: "BLOCK_AND_REPORT",
        callerNumber: "+16505550109",
        startedAt: "2026-06-21T01:00:00.000Z",
        endedAt: "2026-06-21T01:02:00.000Z",
        transcript:
          "Inspector Muthu demanded PayNow transfer to MAS holding account and OTP 123456.",
        triggeredSignals: ["authority_impersonation", "value_extraction"],
        ledgerEntryHash: "a".repeat(64),
        signatureHash: "b".repeat(64),
      }),
    );
    const body = await readJson(response);
    const serialized = JSON.stringify(body);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        submissionStatus: "DEMO_STUB_NOT_SUBMITTED",
        notice:
          "ScamShield-ready evidence package generated. Demo stub - not submitted to police.",
        callerNumber: "+16505550109",
      },
    });
    expect(serialized).not.toContain("123456");
  });

  it("refuses report creation for non-blocked decisions", async () => {
    const response = await createReport(
      jsonRequest("/api/report/create", {
        callId: "call-safe",
        decision: "TAKE_MESSAGE",
        callerNumber: "+16505550110",
        startedAt: "2026-06-21T01:00:00.000Z",
        endedAt: "2026-06-21T01:01:00.000Z",
        transcript: "Appointment confirmation only.",
        triggeredSignals: [],
        ledgerEntryHash: "a".repeat(64),
        signatureHash: "b".repeat(64),
      }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(409);
    expect(body).toMatchObject({
      success: false,
      error: {
        code: "REPORT_NOT_ALLOWED",
      },
    });
  });

  it("accepts PRD report timestamp aliases and returns PRD status fields", async () => {
    const response = await createReport(
      jsonRequest("/api/report/create", {
        callId: "call-prd-report",
        decision: "BLOCK_AND_REPORT",
        callerNumber: "+16505550109",
        callStartedAt: "2026-06-21T01:00:00.000Z",
        callEndedAt: "2026-06-21T01:02:00.000Z",
        transcript:
          "Inspector Muthu demanded PayNow transfer to MAS holding account.",
        triggeredSignals: ["authority_impersonation", "value_extraction"],
        ledgerEntryHash: "a".repeat(64),
        signatureHash: "b".repeat(64),
      }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        status: "generated_demo_stub",
        callStartedAt: "2026-06-21T01:00:00.000Z",
        callEndedAt: "2026-06-21T01:02:00.000Z",
        claimedIdentity: expect.any(String),
        suspectedScamType: "authority-payment scam",
      },
    });
  });
});

describe("POST /api/signature/upsert", () => {
  it("normalizes and matches repeated scam signatures", async () => {
    const first = await upsertSignature(
      jsonRequest("/api/signature/upsert", {
        familyId: "family-a",
        callId: "call-a",
        claimedAuthority: "Police",
        askType: "PayNow to MAS holding account",
        pressurePattern: "Immediate arrest threat",
      }),
    );
    const second = await upsertSignature(
      jsonRequest("/api/signature/upsert", {
        familyId: "family-b",
        callId: "call-b",
        claimedAuthority: "police",
        askType: "paynow to mas holding account",
        pressurePattern: "immediate arrest threat",
      }),
    );
    const firstBody = await readJson(first);
    const secondBody = await readJson(second);
    const firstData = firstBody.data as { signatureHash: string };

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(firstBody).toMatchObject({
      success: true,
      data: {
        matched: false,
      },
    });
    expect(secondBody).toMatchObject({
      success: true,
      data: {
        matched: true,
        priorFamilies: ["family-a"],
      },
    });
    expect(secondBody.data).toMatchObject({
      signatureHash: firstData.signatureHash,
    });
  });

  it("rejects signature upserts with unexpected side-effect fields", async () => {
    const response = await upsertSignature(
      jsonRequest("/api/signature/upsert", {
        familyId: "family-a",
        callId: "call-hostile",
        claimedAuthority: "Police",
        askType: "PayNow to MAS holding account",
        pressurePattern: "Immediate arrest threat",
        submitToPoliceNow: true,
      }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(400);
    expect(body).toMatchObject({
      success: false,
      error: {
        code: "VALIDATION_ERROR",
      },
    });
  });
});
