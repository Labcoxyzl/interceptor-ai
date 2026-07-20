import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSupabaseClient, type FakeSupabase } from "./fake-supabase";

const supabaseHolder = vi.hoisted(() => ({ current: null as FakeSupabase | null }));

vi.mock("@/app/api/_lib/supabase-server", () => ({
  getSupabaseAdminClient: () => {
    if (!supabaseHolder.current) {
      throw new Error("Fake Supabase client was not initialized for this test.");
    }

    return supabaseHolder.current.client;
  },
  resetSupabaseAdminClientForTests: () => {},
}));

const { POST: supervisorCheck } = await import(
  "@/app/api/elevenlabs/supervisor-check/route"
);
const { jsonRequest, readJson, withEnv } = await import("./test-helpers");

const supervisorSecretFixture = "supervisor-secret-fixture";
const sessionFixture = {
  id: "CAcachedsupervisor",
  call_sid: "CAcachedsupervisor",
  conversation_id: "conv_cached_supervisor",
  agent_id: "agent_jane",
  protected_number: "+16505550100",
  caller_number: "+16505550123",
  status: "active",
  monitoring_status: "streaming",
  risk_level: "BLOCK",
  risk_score: 94,
  decision: "BLOCK_AND_REPORT",
  started_at: "2026-06-24T12:00:00.000Z",
  ended_at: null,
  last_event_at: "2026-06-24T12:00:18.000Z",
  created_at: "2026-06-24T12:00:00.000Z",
  updated_at: "2026-06-24T12:00:18.000Z",
};

describe("ElevenLabs supervisor_check webhook", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.ELEVENLABS_SUPERVISOR_TOOL_SECRET;
    delete process.env.ELEVENLABS_LIVE_INGEST_SECRET;
    vi.unstubAllGlobals();
  });

  it("returns the cached supervisor decision without calling OpenAI", async () => {
    supabaseHolder.current!.activeCallSessions.set(
      sessionFixture.id,
      sessionFixture,
    );
    supabaseHolder.current!.liveCallEvents.set("risk_1", {
      id: "risk_1",
      session_id: sessionFixture.id,
      conversation_id: sessionFixture.conversation_id,
      event_type: "risk.updated",
      speaker: null,
      text: null,
      signals: [
        {
          type: "authority_impersonation",
          label: "Authority impersonation",
          score: 3,
          evidence: ["Police Cantonment Complex"],
        },
        {
          type: "value_extraction",
          label: "Value extraction",
          score: 4,
          evidence: ["PayNow her balance"],
        },
      ],
      risk_delta: 94,
      provider_event: {
        source: "openai_live_risk",
        model: "gpt-4o-mini",
        riskLevel: "BLOCK",
        riskScore: 94,
        summary: "Caller impersonated police and demanded a bank transfer.",
      },
      provider_event_at: null,
      created_at: "2026-06-24T12:00:18.000Z",
    });
    supabaseHolder.current!.liveCallEvents.set("decision_1", {
      id: "decision_1",
      session_id: sessionFixture.id,
      conversation_id: sessionFixture.conversation_id,
      event_type: "decision.updated",
      speaker: null,
      text: null,
      signals: ["authority_impersonation", "value_extraction"],
      risk_delta: 94,
      provider_event: {
        source: "live_risk_supervisor",
        decision: "BLOCK_AND_REPORT",
        shouldEndCall: true,
        endCallReason: "malicious_or_high_risk_scam",
        agentInstruction:
          "Use the door excuse and terminate the call immediately.",
      },
      provider_event_at: null,
      created_at: "2026-06-24T12:00:19.000Z",
    });
    const fetchSpy = vi.fn(async () =>
      Response.json({ should_not: "be called" }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    await withEnv(
      {
        ELEVENLABS_SUPERVISOR_TOOL_SECRET: supervisorSecretFixture,
        OPENAI_API_KEY: "openai-key-that-must-not-be-used",
      },
      async () => {
        const response = await supervisorCheck(
          supervisorRequest({
            tool_call_id: "tool_call_1",
            tool_name: "supervisor_check",
            conversation_id: "conv_cached_supervisor",
            parameters: {
              callSid: "CAcachedsupervisor",
              reason: "caller asked for bank transfer",
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          result: {
            status: "ready",
            sessionId: "CAcachedsupervisor",
            conversationId: "conv_cached_supervisor",
            riskLevel: "BLOCK",
            riskScore: 94,
            decision: "BLOCK_AND_REPORT",
            shouldEndCall: true,
            endCallReason: "malicious_or_high_risk_scam",
            signals: ["authority_impersonation", "value_extraction"],
          },
        });
        expect(JSON.stringify(body)).toContain("end_call");
        expect(JSON.stringify(body)).toContain("door");
        expect(JSON.stringify(body)).not.toContain("openai-key-that-must-not-be-used");
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );
  });

  it("uses system dynamic identifiers from the tool parameters", async () => {
    supabaseHolder.current!.activeCallSessions.set("session_by_conversation", {
      ...sessionFixture,
      id: "session_by_conversation",
      call_sid: null,
      conversation_id: "conv_from_system_variable",
      risk_level: "WATCH",
      risk_score: 22,
      decision: "TAKE_MESSAGE",
    });

    await withEnv(
      { ELEVENLABS_SUPERVISOR_TOOL_SECRET: supervisorSecretFixture },
      async () => {
        const response = await supervisorCheck(
          supervisorRequest({
            tool_call_id: "tool_call_2",
            tool_name: "supervisor_check",
            parameters: {
              system__conversation_id: "conv_from_system_variable",
              system__caller_id: "+16505550123",
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          result: {
            status: "ready",
            sessionId: "session_by_conversation",
            conversationId: "conv_from_system_variable",
            riskLevel: "WATCH",
            riskScore: 22,
            decision: "TAKE_MESSAGE",
            shouldEndCall: false,
          },
        });
      },
    );
  });

  it("returns a safe continue instruction when no live session is available", async () => {
    await withEnv(
      { ELEVENLABS_SUPERVISOR_TOOL_SECRET: supervisorSecretFixture },
      async () => {
        const response = await supervisorCheck(
          supervisorRequest({
            tool_call_id: "tool_call_3",
            tool_name: "supervisor_check",
            conversation_id: "conv_unknown",
            parameters: {
              callSid: "CAunknown",
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          result: {
            status: "not_found",
            riskLevel: "LOW",
            riskScore: 0,
            decision: "TAKE_MESSAGE",
            shouldEndCall: false,
          },
        });
        expect(JSON.stringify(body)).toContain("Continue");
        expect(JSON.stringify(body)).not.toContain(supervisorSecretFixture);
      },
    );
  });

  it("rejects unauthenticated supervisor tool requests", async () => {
    await withEnv(
      { ELEVENLABS_SUPERVISOR_TOOL_SECRET: supervisorSecretFixture },
      async () => {
        const response = await supervisorCheck(
          jsonRequest("/api/elevenlabs/supervisor-check", {
            tool_call_id: "tool_call_4",
            tool_name: "supervisor_check",
            parameters: {
              callSid: "CAcachedsupervisor",
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(401);
        expect(body).toMatchObject({
          success: false,
          error: {
            code: "ELEVENLABS_SUPERVISOR_TOOL_UNAUTHORIZED",
          },
        });
        expect(JSON.stringify(body)).not.toContain(supervisorSecretFixture);
      },
    );
  });
});

function supervisorRequest(body: unknown) {
  return jsonRequest("/api/elevenlabs/supervisor-check", body, {
    headers: {
      "x-interceptor-webhook-secret": supervisorSecretFixture,
    },
  });
}
