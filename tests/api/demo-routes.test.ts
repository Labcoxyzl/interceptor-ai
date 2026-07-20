import { describe, expect, it } from "vitest";

import { POST as nextDemoEvent } from "@/app/api/demo/event/route";
import { POST as resetDemo } from "@/app/api/demo/reset/route";
import { jsonRequest, readJson } from "./test-helpers";

describe("deterministic demo routes", () => {
  it("resets the scripted demo state", async () => {
    const response = await resetDemo(
      jsonRequest("/api/demo/reset", { scenarioId: "police_mas_scam" }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        scenarioId: "police_mas_scam",
        nextStep: 0,
        mode: "scripted",
      },
    });
  });

  it("drives the police scam scenario to block, ledger, report, and signature", async () => {
    await resetDemo(jsonRequest("/api/demo/reset", { scenarioId: "police_mas_scam" }));

    const first = await nextDemoEvent(
      jsonRequest("/api/demo/event", { scenarioId: "police_mas_scam" }),
    );
    const second = await nextDemoEvent(
      jsonRequest("/api/demo/event", { scenarioId: "police_mas_scam" }),
    );
    const firstBody = await readJson(first);
    const secondBody = await readJson(second);

    expect(first.status).toBe(200);
    expect(firstBody).toMatchObject({
      success: true,
      data: {
        risk: {
          signals: expect.arrayContaining([
            expect.objectContaining({ type: "authority_impersonation" }),
          ]),
        },
      },
    });
    expect(second.status).toBe(200);
    expect(secondBody).toMatchObject({
      success: true,
      data: {
        final: true,
        decision: {
          decision: "BLOCK_AND_REPORT",
        },
        ledgerEntry: {
          entryHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
        reportPackage: {
          submissionStatus: "DEMO_STUB_NOT_SUBMITTED",
        },
        signature: {
          signatureHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      },
    });
  });

  it("keeps the legitimate polyclinic scenario out of block state", async () => {
    await resetDemo(jsonRequest("/api/demo/reset", { scenarioId: "polyclinic" }));

    const response = await nextDemoEvent(
      jsonRequest("/api/demo/event", { scenarioId: "polyclinic" }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        final: true,
        risk: {
          riskLevel: "LOW",
        },
        decision: {
          decision: "TAKE_MESSAGE",
        },
      },
    });
  });

  it("uses a prior scam signature to block Family B faster", async () => {
    await resetDemo(jsonRequest("/api/demo/reset", { scenarioId: "police_mas_scam" }));
    await nextDemoEvent(
      jsonRequest("/api/demo/event", { scenarioId: "police_mas_scam" }),
    );
    await nextDemoEvent(
      jsonRequest("/api/demo/event", { scenarioId: "police_mas_scam" }),
    );

    await resetDemo(
      jsonRequest("/api/demo/reset", { scenarioId: "family_b_signature_match" }),
    );
    const response = await nextDemoEvent(
      jsonRequest("/api/demo/event", { scenarioId: "family_b_signature_match" }),
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        final: true,
        risk: {
          signals: expect.arrayContaining([
            expect.objectContaining({ type: "known_signature_match" }),
          ]),
        },
        decision: {
          decision: "BLOCK_AND_REPORT",
        },
      },
    });
  });
});
