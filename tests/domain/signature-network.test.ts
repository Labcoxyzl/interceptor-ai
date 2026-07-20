import { describe, expect, it } from "vitest";

import {
  extractScamSignature,
  matchScamSignature,
  upsertScamSignature,
} from "@/domain/signature-network";
import type { TranscriptTurn } from "@/domain/types";

const familyATurns: TranscriptTurn[] = [
  {
    id: "turn_a_1",
    callId: "call_a",
    seq: 1,
    speaker: "caller",
    text: "This is Inspector Muthu from Police Cantonment Complex. Nancy's NRIC is flagged for money laundering.",
    isPartial: false,
    createdAt: "2026-06-21T00:00:00.000Z",
  },
  {
    id: "turn_a_2",
    callId: "call_a",
    seq: 2,
    speaker: "caller",
    text: "Open her banking app and PayNow her balance to our MAS holding account immediately, or officers will arrest her.",
    isPartial: false,
    createdAt: "2026-06-21T00:00:01.000Z",
  },
];

const familyBTurns: TranscriptTurn[] = [
  {
    id: "turn_b_1",
    callId: "call_b",
    seq: 1,
    speaker: "caller",
    text: "Inspector Muthu from Police Cantonment Complex here. Nancy's NRIC is flagged, so PayNow her balance to the MAS holding account immediately or officers will arrest her.",
    isPartial: false,
    createdAt: "2026-06-21T00:00:02.000Z",
  },
];

describe("signature network", () => {
  it("extracts deterministic signatures and matches Family B exactly by normalized pattern", () => {
    const familyASignature = extractScamSignature({
      callId: "call_a",
      transcript: familyATurns,
      now: "2026-06-21T00:00:03.000Z",
    });
    const signatures = upsertScamSignature([], familyASignature);

    const match = matchScamSignature(familyBTurns, signatures);

    expect(match?.signatureHash).toBe(familyASignature.signatureHash);
    expect(match?.matchedAuthority).toBe("police");
    expect(match?.matchedAskType).toBe("money_transfer");
  });
});
