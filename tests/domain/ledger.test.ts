import { describe, expect, it } from "vitest";

import { appendLedgerEntry, validateLedgerChain } from "@/domain/ledger";

describe("ledger", () => {
  it("appends a valid hash chain", () => {
    const first = appendLedgerEntry([], {
      id: "ledger_1",
      familyId: "family_a",
      callId: "call_a",
      eventType: "CALL_DECISION",
      timestamp: "2026-06-21T00:00:00.000Z",
      payload: { decision: "BLOCK_AND_REPORT", riskScore: 3 },
    });
    const second = appendLedgerEntry(first.entries, {
      id: "ledger_2",
      familyId: "family_a",
      callId: "call_a",
      eventType: "REPORT_CREATED",
      timestamp: "2026-06-21T00:00:01.000Z",
      payload: { reportStatus: "generated_demo_stub" },
    });

    expect(validateLedgerChain(second.entries)).toEqual({
      valid: true,
      invalidEntryId: null,
    });
    expect(second.entry.previousHash).toBe(first.entry.entryHash);
  });

  it("fails validation when a stored payload is tampered", () => {
    const { entries } = appendLedgerEntry([], {
      id: "ledger_1",
      familyId: "family_a",
      callId: "call_a",
      eventType: "CALL_DECISION",
      timestamp: "2026-06-21T00:00:00.000Z",
      payload: { transcript: ["original"], riskScore: 3 },
    });
    const tampered = [
      {
        ...entries[0],
        payload: { transcript: ["changed"], riskScore: 3 },
      },
    ];

    expect(validateLedgerChain(tampered)).toEqual({
      valid: false,
      invalidEntryId: "ledger_1",
    });
  });
});
