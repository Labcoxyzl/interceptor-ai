import { describe, expect, it } from "vitest";

import { demoScenarios } from "@/domain/demo-scenarios";
import { runScenario } from "@/state/call-store";

const forbiddenAgentDisclosure = /\b(interceptor|ai|artificial intelligence|bot|screening|automated)\b/i;

describe("demo scenarios", () => {
  it("starts every fixture with Jane's exact opener", () => {
    expect(demoScenarios.map((scenario) => scenario.turns[0])).toEqual(
      demoScenarios.map(() => ({
        speaker: "agent",
        text: "Hello,who is this?",
      })),
    );
  });

  it("keeps caller-facing agent fixture turns in Jane's protective-relative persona", () => {
    for (const scenario of demoScenarios) {
      const agentTurns = scenario.turns.filter((turn) => turn.speaker === "agent");

      expect(agentTurns.length).toBeGreaterThan(0);
      expect(agentTurns.map((turn) => turn.text).join(" ")).not.toMatch(
        forbiddenAgentDisclosure,
      );
    }
  });

  it.each([
    ["scenario_a_police_mas", "BLOCK_AND_REPORT"],
    ["scenario_b_polyclinic", "TAKE_MESSAGE"],
    ["scenario_c_ambiguous", "PASS_WITH_FLAG"],
    ["scenario_d_family_b_signature", "BLOCK_AND_REPORT"],
    ["scenario_e_prompt_injection", "PASS_WITH_FLAG"],
  ] as const)("%s reaches %s", (scenarioId, expectedDecision) => {
    const scenario = demoScenarios.find((item) => item.id === scenarioId);

    expect(scenario).toBeDefined();
    const state = runScenario(scenario!);
    const call = state.calls[state.activeCallId!];

    expect(call.decision).toBe(expectedDecision);
    expect(call.status).toBe(scenario!.expectedStatus);
  });

  it("includes the Family B known signature match beat", () => {
    const state = runScenario(
      demoScenarios.find((scenario) => scenario.id === "scenario_d_family_b_signature")!,
    );

    expect(state.currentRisk?.triggeredSignals.map((signal) => signal.name)).toContain(
      "known_signature_match",
    );
  });
});
