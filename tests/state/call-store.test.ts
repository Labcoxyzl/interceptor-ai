import { describe, expect, it } from "vitest";

import { demoScenarios } from "@/domain/demo-scenarios";
import {
  callStoreReducer,
  createInitialCallState,
  runScenario,
  validateStateLedger,
} from "@/state/call-store";

describe("call store", () => {
  it("updates immutably while processing scripted caller turns", () => {
    const initial = createInitialCallState();
    const scenario = demoScenarios.find(
      (item) => item.id === "scenario_a_police_mas",
    )!;
    const started = callStoreReducer(initial, {
      type: "START_SCENARIO",
      scenario,
      now: "2026-06-21T00:00:00.000Z",
    });
    const updated = callStoreReducer(started, {
      type: "INJECT_TURN",
      turn: scenario.turns[0],
      now: "2026-06-21T00:00:01.000Z",
    });

    expect(initial.activeCallId).toBeNull();
    expect(started).not.toBe(initial);
    expect(updated).not.toBe(started);
    expect(started.transcript).toHaveLength(0);
    expect(updated.transcript).toHaveLength(1);
  });

  it("runs terminal side effects for blocked calls without external APIs", () => {
    const state = runScenario(
      demoScenarios.find((scenario) => scenario.id === "scenario_a_police_mas")!,
    );

    expect(state.ledger.length).toBeGreaterThan(0);
    expect(state.reports).toHaveLength(1);
    expect(state.signatures).toHaveLength(1);
    expect(validateStateLedger(state)).toEqual({
      valid: true,
      invalidEntryId: null,
    });
  });

  it("makes the demo tamper action fail ledger validation", () => {
    const state = runScenario(
      demoScenarios.find((scenario) => scenario.id === "scenario_a_police_mas")!,
    );
    const tampered = callStoreReducer(state, {
      type: "TAMPER_LEDGER_PAYLOAD",
      entryId: state.ledger[0].id,
      field: "riskScore",
      value: 999,
    });

    expect(validateStateLedger(tampered)).toEqual({
      valid: false,
      invalidEntryId: state.ledger[0].id,
    });
  });

  it("invalidates the ledger when a stored transcript payload is tampered", () => {
    const state = runScenario(
      demoScenarios.find((scenario) => scenario.id === "scenario_a_police_mas")!,
    );
    const tampered = callStoreReducer(state, {
      type: "TAMPER_LEDGER_PAYLOAD",
      entryId: state.ledger[0].id,
      field: "transcript",
      value: [{ seq: 1, speaker: "caller", text: "changed after signing" }],
    });

    expect(validateStateLedger(tampered)).toEqual({
      valid: false,
      invalidEntryId: state.ledger[0].id,
    });
  });

  it("only marks Family B as a known signature match after Family A creates the signature", () => {
    const familyAScenario = demoScenarios.find(
      (scenario) => scenario.id === "scenario_a_police_mas",
    )!;
    const familyBScenario = demoScenarios.find(
      (scenario) => scenario.id === "scenario_d_family_b_signature",
    )!;
    const familyBWithoutPreseed = {
      ...familyBScenario,
      preseedSignatureScenarioId: undefined,
    };

    const isolatedFamilyBState = runScenario(
      familyBWithoutPreseed,
      createInitialCallState(),
    );
    const familyAState = runScenario(familyAScenario);
    const dependentFamilyBState = runScenario(familyBWithoutPreseed, familyAState);

    expect(
      isolatedFamilyBState.currentRisk?.triggeredSignals.map((signal) => signal.name),
    ).not.toContain("known_signature_match");
    expect(
      dependentFamilyBState.currentRisk?.triggeredSignals.map(
        (signal) => signal.name,
      ),
    ).toContain("known_signature_match");
  });
});
