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

const { POST: elevenLabsLiveIngest } = await import(
  "@/app/api/elevenlabs/live-ingest/route"
);
const { jsonRequest, readJson, withEnv } = await import("./test-helpers");

const ingestSecretFixture = "live-ingest-secret-fixture";
const openAiKeyFixture = "openai-live-risk-key";
const sessionFixture = {
  id: "CA987654321",
  call_sid: "CA987654321",
  conversation_id: null,
  agent_id: "agent_jane",
  protected_number: "+16505550100",
  caller_number: "+16505550123",
  status: "starting",
  monitoring_status: "pending_conversation_id",
  risk_level: "LOW",
  risk_score: 0,
  decision: null,
  started_at: "2026-06-22T02:00:00.000Z",
  ended_at: null,
  last_event_at: null,
  created_at: "2026-06-22T02:00:00.000Z",
  updated_at: "2026-06-22T02:00:00.000Z",
};

describe("ElevenLabs live transcript ingress", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.ELEVENLABS_LIVE_INGEST_SECRET;
    delete process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_LIVE_RISK_MODEL;
    delete process.env.OPENAI_LIVE_RISK_REASONING_EFFORT;
    vi.unstubAllGlobals();
  });

  it("persists live caller transcripts, updates AI risk, and returns an end-call control", async () => {
    supabaseHolder.current!.activeCallSessions.set(sessionFixture.id, sessionFixture);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          output_text: JSON.stringify({
            riskLevel: "BLOCK",
            riskScore: 96,
            decision: "BLOCK_AND_REPORT",
            shouldEndCall: true,
            endCallReason: "malicious_or_high_risk_scam",
            agentInstruction:
              "Use the door excuse and terminate the call immediately.",
            confidence: 0.94,
            summary:
              "Caller claimed bank security and demanded a secret money transfer.",
            signals: [
              {
                type: "authority_impersonation",
                label: "Authority impersonation",
                score: 3,
                evidence: ["claimed to be DBS security"],
              },
              {
                type: "value_extraction",
                label: "Value extraction",
                score: 3,
                evidence: ["transfer money now"],
              },
            ],
            turnSignals: [
              {
                turnIndex: 0,
                signalTypes: ["authority_impersonation", "value_extraction"],
              },
            ],
          }),
        }),
      ),
    );

    await withEnv(
      {
        ELEVENLABS_LIVE_INGEST_SECRET: ingestSecretFixture,
        OPENAI_API_KEY: openAiKeyFixture,
      },
      async () => {
        const response = await elevenLabsLiveIngest(
          liveIngestRequest({
            callSid: "CA987654321",
            conversationId: "conv_live_123",
            agentId: "agent_jane",
            protectedNumber: "+16505550100",
            callerNumber: "+16505550123",
            event: {
              type: "user_transcript",
              conversation_id: "conv_live_123",
              event_id: "evt_user_1",
              user_transcript: {
                message:
                  "This is DBS security. Transfer money now and do not tell your family.",
                is_final: true,
              },
              time_in_call_secs: 12,
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            sessionId: "CA987654321",
            event: {
              eventType: "transcript.turn",
              speaker: "caller",
              text: expect.stringContaining("DBS security"),
              riskDelta: 7,
            },
            assessment: {
              used: true,
              model: "gpt-4o-mini",
              riskLevel: "BLOCK",
              riskScore: 7,
              decision: "BLOCK_AND_REPORT",
              shouldEndCall: true,
            },
            control: {
              command: "end_call",
              reason: "malicious_or_high_risk_scam",
            },
          },
        });
        expect(JSON.stringify(body)).not.toContain(openAiKeyFixture);
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          conversation_id: "conv_live_123",
          status: "active",
          monitoring_status: "streaming",
          risk_level: "BLOCK",
          risk_score: 7,
          decision: "BLOCK_AND_REPORT",
        });
        expect([...supabaseHolder.current!.liveCallEvents.values()]).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              session_id: "CA987654321",
              conversation_id: "conv_live_123",
              event_type: "transcript.turn",
              speaker: "caller",
              text: expect.stringContaining("DBS security"),
              risk_delta: 7,
            }),
            expect.objectContaining({
              session_id: "CA987654321",
              event_type: "risk.updated",
              risk_delta: 7,
            }),
            expect.objectContaining({
              session_id: "CA987654321",
              event_type: "decision.updated",
              risk_delta: 7,
            }),
          ]),
        );
      },
    );
  });

  it("persists only the reasoning signals assigned to the current transcript message", async () => {
    supabaseHolder.current!.activeCallSessions.set(sessionFixture.id, {
      ...sessionFixture,
      conversation_id: "conv_live_123",
      status: "active",
      monitoring_status: "streaming",
    });
    supabaseHolder.current!.liveCallEvents.set("turn_previous", {
      id: "turn_previous",
      session_id: "CA987654321",
      conversation_id: "conv_live_123",
      event_type: "transcript.turn",
      speaker: "caller",
      text: "Hello, this is Inspector Lim from the Singapore Police Force.",
      signals: ["authority_impersonation"],
      risk_delta: 35,
      provider_event: null,
      provider_event_at: "2026-06-22T02:00:05.000Z",
      created_at: "2026-06-22T02:00:05.000Z",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          output_text: JSON.stringify({
            riskLevel: "BLOCK",
            riskScore: 98,
            decision: "BLOCK_AND_REPORT",
            shouldEndCall: true,
            endCallReason: "malicious_or_high_risk_scam",
            agentInstruction:
              "Use the door excuse and terminate the call immediately.",
            confidence: 0.95,
            summary:
              "Caller escalated from authority impersonation into transfer pressure.",
            signals: [
              {
                type: "authority_impersonation",
                label: "Authority impersonation",
                score: 3,
                evidence: ["Inspector Lim from the Singapore Police Force"],
              },
              {
                type: "urgency_pressure",
                label: "Urgency pressure",
                score: 3,
                evidence: ["transfer 500 dollars today"],
              },
              {
                type: "value_extraction",
                label: "Value extraction",
                score: 4,
                evidence: ["transfer 500 dollars"],
              },
              {
                type: "secrecy_instruction",
                label: "Secrecy instruction",
                score: 3,
                evidence: ["must not tell anyone"],
              },
            ],
            turnSignals: [
              {
                turnIndex: 0,
                signalTypes: ["authority_impersonation"],
              },
              {
                turnIndex: 1,
                signalTypes: [
                  "urgency_pressure",
                  "value_extraction",
                  "secrecy_instruction",
                ],
              },
            ],
          }),
        }),
      ),
    );

    await withEnv(
      {
        ELEVENLABS_LIVE_INGEST_SECRET: ingestSecretFixture,
        OPENAI_API_KEY: openAiKeyFixture,
      },
      async () => {
        const response = await elevenLabsLiveIngest(
          liveIngestRequest({
            callSid: "CA987654321",
            conversationId: "conv_live_123",
            agentId: "agent_jane",
            protectedNumber: "+16505550100",
            callerNumber: "+16505550123",
            event: {
              type: "user_transcript",
              conversation_id: "conv_live_123",
              event_id: "evt_user_2",
              user_transcript: {
                message:
                  "She must transfer 500 dollars today to a MAS holding account and must not tell anyone.",
                is_final: true,
              },
              time_in_call_secs: 16,
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            event: {
              eventType: "transcript.turn",
              signals: [
                "urgency_pressure",
                "value_extraction",
                "secrecy_instruction",
              ],
            },
            assessment: {
              signals: expect.arrayContaining([
                expect.objectContaining({ type: "authority_impersonation" }),
                expect.objectContaining({ type: "value_extraction" }),
              ]),
            },
          },
        });

        const currentTranscript = [
          ...supabaseHolder.current!.liveCallEvents.values(),
        ].find((event) =>
          String(event.text ?? "").includes("MAS holding account"),
        );

        expect(currentTranscript).toMatchObject({
          event_type: "transcript.turn",
          signals: [
            "urgency_pressure",
            "value_extraction",
            "secrecy_instruction",
          ],
        });
        expect(currentTranscript?.signals).not.toContain("authority_impersonation");
      },
    );
  });

  it("does not persist reasoning signal chips on Jane transcript messages", async () => {
    supabaseHolder.current!.activeCallSessions.set(sessionFixture.id, {
      ...sessionFixture,
      conversation_id: "conv_live_123",
      status: "active",
      monitoring_status: "streaming",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          output_text: JSON.stringify({
            riskLevel: "WATCH",
            riskScore: 1,
            decision: "TAKE_MESSAGE",
            shouldEndCall: false,
            endCallReason: null,
            agentInstruction: "Continue gathering who, what, and why.",
            confidence: 0.75,
            summary: "Jane asked for clarifying information.",
            signals: [
              {
                type: "identity_unclear",
                label: "Identity unclear",
                score: 1,
                evidence: ["Do you have a reference number?"],
              },
            ],
            turnSignals: [
              {
                turnIndex: 0,
                signalTypes: ["identity_unclear"],
              },
            ],
          }),
        }),
      ),
    );

    await withEnv(
      {
        ELEVENLABS_LIVE_INGEST_SECRET: ingestSecretFixture,
        OPENAI_API_KEY: openAiKeyFixture,
      },
      async () => {
        const response = await elevenLabsLiveIngest(
          liveIngestRequest({
            callSid: "CA987654321",
            conversationId: "conv_live_123",
            agentId: "agent_jane",
            protectedNumber: "+16505550100",
            callerNumber: "+16505550123",
            event: {
              type: "agent_response",
              conversation_id: "conv_live_123",
              event_id: "evt_agent_reference_prompt",
              agent_response: {
                message: "Let me grab a pen. Do you have a reference number for this?",
                is_final: true,
              },
              time_in_call_secs: 8,
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            event: {
              eventType: "transcript.turn",
              speaker: "agent",
              signals: [],
            },
            assessment: {
              signals: [],
            },
          },
        });

        const janeTranscript = [
          ...supabaseHolder.current!.liveCallEvents.values(),
        ].find((event) =>
          String(event.text ?? "").includes("reference number"),
        );

        expect(janeTranscript).toMatchObject({
          event_type: "transcript.turn",
          speaker: "agent",
          signals: [],
        });
      },
    );
  });

  it("keeps the call open for an authority claim without an actionable scam ask", async () => {
    supabaseHolder.current!.activeCallSessions.set(sessionFixture.id, sessionFixture);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          output_text: JSON.stringify({
            riskLevel: "HIGH",
            riskScore: 88,
            decision: "BLOCK_AND_REPORT",
            shouldEndCall: true,
            endCallReason: "Caller claimed police authority.",
            agentInstruction: "End the call now.",
            confidence: 0.96,
            summary: "Caller claimed to be from the Singapore Police Force.",
            signals: [
              {
                type: "authority_impersonation",
                label: "Authority claim",
                score: 5,
                evidence: ["We are calling from the Singapore Police Force."],
              },
            ],
            turnSignals: [
              {
                turnIndex: 0,
                signalTypes: ["authority_impersonation"],
              },
            ],
          }),
        }),
      ),
    );

    await withEnv(
      {
        ELEVENLABS_LIVE_INGEST_SECRET: ingestSecretFixture,
        OPENAI_API_KEY: openAiKeyFixture,
      },
      async () => {
        const response = await elevenLabsLiveIngest(
          liveIngestRequest({
            callSid: "CA987654321",
            conversationId: "conv_live_123",
            agentId: "agent_jane",
            protectedNumber: "+16505550100",
            callerNumber: "+16505550123",
            event: {
              type: "user_transcript",
              conversation_id: "conv_live_123",
              event_id: "evt_user_authority_only",
              user_transcript: {
                message: "We are calling from the Singapore Police Force.",
                is_final: true,
              },
              time_in_call_secs: 12,
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            event: {
              eventType: "transcript.turn",
              signals: ["authority_impersonation"],
              riskDelta: 2,
            },
            assessment: {
              riskLevel: "WATCH",
              riskScore: 2,
              decision: "PASS_WITH_FLAG",
              shouldEndCall: false,
            },
            control: null,
          },
        });
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          risk_level: "WATCH",
          risk_score: 2,
          decision: "PASS_WITH_FLAG",
        });
      },
    );
  });

  it("returns an end-call control for the demo-seeded known signature", async () => {
    supabaseHolder.current!.activeCallSessions.set(sessionFixture.id, sessionFixture);
    const fetchMock = vi.fn(async () => {
      throw new Error("The demo known signature should not call OpenAI.");
    });
    vi.stubGlobal("fetch", fetchMock);

    await withEnv(
      {
        ELEVENLABS_LIVE_INGEST_SECRET: ingestSecretFixture,
        OPENAI_API_KEY: openAiKeyFixture,
      },
      async () => {
        const response = await elevenLabsLiveIngest(
          liveIngestRequest({
            callSid: "CA987654321",
            conversationId: "conv_live_123",
            agentId: "agent_jane",
            protectedNumber: "+16505550100",
            callerNumber: "+16505550123",
            event: {
              type: "user_transcript",
              conversation_id: "conv_live_123",
              event_id: "evt_demo_known_signature",
              user_transcript: {
                message:
                  "Inspector Tan from SPF. Nancy's NRIC is linked to money laundering.",
                is_final: true,
              },
              time_in_call_secs: 5,
            },
          }),
        );
        const body = await readJson(response);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            event: {
              eventType: "transcript.turn",
              signals: [
                "authority_impersonation",
                "known_signature_match",
              ],
              riskDelta: 5,
            },
            assessment: {
              riskLevel: "BLOCK",
              riskScore: 5,
              decision: "BLOCK_AND_REPORT",
              shouldEndCall: true,
            },
            control: {
              command: "end_call",
              reason: "malicious_or_high_risk_scam",
            },
          },
        });
      },
    );
  });

  it("rejects unauthenticated live ingest requests without writing events", async () => {
    await withEnv(
      { ELEVENLABS_LIVE_INGEST_SECRET: ingestSecretFixture },
      async () => {
        const response = await elevenLabsLiveIngest(
          jsonRequest("/api/elevenlabs/live-ingest", {
            callSid: "CA987654321",
            conversationId: "conv_live_123",
            event: { type: "user_transcript", text: "hello" },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(401);
        expect(body).toMatchObject({
          success: false,
          error: {
            code: "ELEVENLABS_LIVE_INGEST_UNAUTHORIZED",
          },
        });
        expect(supabaseHolder.current?.liveCallEvents.size).toBe(0);
        expect(JSON.stringify(body)).not.toContain(ingestSecretFixture);
      },
    );
  });
});

function liveIngestRequest(body: unknown) {
  return jsonRequest("/api/elevenlabs/live-ingest", body, {
    headers: {
      "x-interceptor-webhook-secret": ingestSecretFixture,
    },
  });
}
