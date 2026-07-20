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

const { POST: twilioInitWebhook } = await import(
  "@/app/api/elevenlabs/twilio-init/route"
);
const {
  finalizeMonitorSessionFromPostCall,
  upsertLiveMonitorSession,
} = await import("@/app/api/_lib/live-monitor-store");
const { GET: getActiveCalls } = await import(
  "@/app/api/monitor/active-calls/route"
);
const { GET: getCallEvents } = await import(
  "@/app/api/monitor/calls/[sessionId]/events/route"
);
const { GET: streamMonitor } = await import("@/app/api/monitor/stream/route");
const { jsonRequest, readJson, withEnv } = await import("./test-helpers");

const initSecretFixture = "elevenlabs-twilio-init-secret";
const monitorAccessTokenFixture = "monitor-token-fixture-32-characters-minimum";
const sessionFixture = {
  id: "CA987654321",
  call_sid: "CA987654321",
  conversation_id: null,
  agent_id: "agent_jane",
  protected_number: "+16505550100",
  caller_number: "+16505550123",
  status: "active",
  monitoring_status: "streaming",
  risk_level: "HIGH",
  risk_score: 84,
  decision: "BLOCK_AND_REPORT",
  started_at: "2026-06-22T02:00:00.000Z",
  ended_at: null,
  last_event_at: "2026-06-22T02:00:08.000Z",
  created_at: "2026-06-22T02:00:00.000Z",
  updated_at: "2026-06-22T02:00:08.000Z",
};

function seedActiveSession(fake: FakeSupabase, overrides = {}) {
  fake.activeCallSessions.set(sessionFixture.id, {
    ...sessionFixture,
    ...overrides,
  });
}

function seedEvents(fake: FakeSupabase) {
  fake.liveCallEvents.set("evt_late", {
    id: "evt_late",
    session_id: sessionFixture.id,
    conversation_id: "conv_123",
    event_type: "agent_response",
    speaker: "agent",
    text: "I can take a message for Nancy.",
    signals: [],
    risk_delta: 0,
    provider_event: { type: "agent_response" },
    provider_event_at: "2026-06-22T02:00:07.000Z",
    created_at: "2026-06-22T02:00:07.000Z",
  });
  fake.liveCallEvents.set("evt_early", {
    id: "evt_early",
    session_id: sessionFixture.id,
    conversation_id: "conv_123",
    event_type: "user_transcript",
    speaker: "caller",
    text: "This is bank security. Transfer money immediately.",
    signals: [{ type: "authority_impersonation", score: 2 }],
    risk_delta: 24,
    provider_event: { type: "user_transcript" },
    provider_event_at: "2026-06-22T02:00:03.000Z",
    created_at: "2026-06-22T02:00:03.000Z",
  });
}

describe("live Twilio monitoring API", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
    process.env.MONITOR_ACCESS_TOKEN = monitorAccessTokenFixture;
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.ELEVENLABS_TWILIO_INIT_SECRET;
    delete process.env.MONITOR_ACCESS_TOKEN;
  });

  it("creates an active session from an authenticated ElevenLabs Twilio init webhook", async () => {
    await withEnv(
      { ELEVENLABS_TWILIO_INIT_SECRET: initSecretFixture },
      async () => {
        const response = await twilioInitWebhook(
          jsonRequest(
            "/api/elevenlabs/twilio-init",
            {
              caller_id: "+16505550123",
              agent_id: "agent_jane",
              called_number: "+16505550100",
              call_sid: "CA987654321",
            },
            {
              headers: {
                "x-interceptor-webhook-secret": initSecretFixture,
              },
            },
          ),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).not.toHaveProperty("success");
        expect(body).toMatchObject({
          type: "conversation_initiation_client_data",
          dynamic_variables: {
            session_id: "CA987654321",
            call_sid: "CA987654321",
            caller_id: "+16505550123",
            called_number: "+16505550100",
            agent_id: "agent_jane",
          },
        });
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          id: "CA987654321",
          call_sid: "CA987654321",
          agent_id: "agent_jane",
          protected_number: "+16505550100",
          caller_number: "+16505550123",
          status: "starting",
          monitoring_status: "pending_conversation_id",
          risk_level: "LOW",
          risk_score: 0,
        });
      },
    );
  });

  it("creates an active session when ElevenLabs sends Twilio init parameters as form data", async () => {
    await withEnv(
      { ELEVENLABS_TWILIO_INIT_SECRET: initSecretFixture },
      async () => {
        const response = await twilioInitWebhook(
          new Request("http://localhost/api/elevenlabs/twilio-init", {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              "x-interceptor-webhook-secret": initSecretFixture,
            },
            body: new URLSearchParams({
              caller_id: "+16505550123",
              agent_id: "agent_jane",
              called_number: "+16505550100",
              call_sid: "CA987654321",
            }),
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          type: "conversation_initiation_client_data",
          dynamic_variables: {
            session_id: "CA987654321",
            call_sid: "CA987654321",
            caller_id: "+16505550123",
            called_number: "+16505550100",
            agent_id: "agent_jane",
          },
        });
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          id: "CA987654321",
          call_sid: "CA987654321",
          status: "starting",
          monitoring_status: "pending_conversation_id",
        });
      },
    );
  });

  it("creates an active session from nested or variant Twilio init parameter names", async () => {
    await withEnv(
      { ELEVENLABS_TWILIO_INIT_SECRET: initSecretFixture },
      async () => {
        const response = await twilioInitWebhook(
          jsonRequest(
            "/api/elevenlabs/twilio-init",
            {
              conversation_initiation_client_data: {
                dynamic_variables: {
                  "caller-id": "+16505550123",
                  "agent id": "agent_jane",
                  "called-number": "+16505550100",
                  "call sid": "CA987654321",
                },
              },
            },
            {
              headers: {
                "x-interceptor-webhook-secret": initSecretFixture,
              },
            },
          ),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          type: "conversation_initiation_client_data",
          dynamic_variables: {
            session_id: "CA987654321",
            call_sid: "CA987654321",
            caller_id: "+16505550123",
            called_number: "+16505550100",
            agent_id: "agent_jane",
          },
        });
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          caller_number: "+16505550123",
          protected_number: "+16505550100",
        });
      },
    );
  });

  it("rejects unauthenticated Twilio init requests without writing a session", async () => {
    await withEnv(
      { ELEVENLABS_TWILIO_INIT_SECRET: initSecretFixture },
      async () => {
        const response = await twilioInitWebhook(
          jsonRequest(
            "/api/elevenlabs/twilio-init",
            {
              caller_id: "+16505550123",
              agent_id: "agent_jane",
              called_number: "+16505550100",
              call_sid: "CA987654321",
            },
            {
              headers: {
                "x-interceptor-webhook-secret": "wrong-secret",
              },
            },
          ),
        );
        const body = await readJson(response);

        expect(response.status).toBe(401);
        expect(body).toMatchObject({
          success: false,
          error: {
            code: "TWILIO_INIT_UNAUTHORIZED",
          },
        });
        expect(supabaseHolder.current?.activeCallSessions.size).toBe(0);
        expect(JSON.stringify(body)).not.toContain(initSecretFixture);
      },
    );
  });

  it("returns masked active call metadata in the response envelope", async () => {
    seedActiveSession(supabaseHolder.current!);

    const response = await getActiveCalls(monitorRequest("/api/monitor/active-calls"));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        calls: [
          {
            id: sessionFixture.id,
            callSid: "CA987654321",
            callerNumberMasked: "+16 **** 0123",
            protectedNumberMasked: "+16 **** 0100",
            status: "active",
            monitoringStatus: "streaming",
            riskLevel: "HIGH",
            riskScore: 84,
            decision: "BLOCK_AND_REPORT",
          },
        ],
      },
    });
    expect(JSON.stringify(body)).not.toContain("+16505550123");
    expect(JSON.stringify(body)).not.toContain("+16505550100");
  });

  it("rejects monitor reads without owner authentication", async () => {
    const response = await getActiveCalls(
      new Request("http://localhost/api/monitor/active-calls"),
    );
    const body = await readJson(response);

    expect(response.status).toBe(401);
    expect(body).toMatchObject({
      success: false,
      error: { code: "MONITOR_AUTH_REQUIRED" },
    });
  });

  it("keeps the strongest live risk state when a later live update is lower risk", async () => {
    seedActiveSession(supabaseHolder.current!, {
      conversation_id: "conv_123",
      risk_level: "HIGH",
      risk_score: 86,
      decision: "BLOCK_AND_REPORT",
    });

    const session = await upsertLiveMonitorSession(
      {
        sessionId: sessionFixture.id,
        conversationId: "conv_123",
        status: "active",
        monitoringStatus: "streaming",
        riskLevel: "LOW",
        riskScore: 18,
        decision: "CONNECT_PARENT",
        lastEventAt: "2026-06-22T02:00:12.000Z",
      },
      new Date("2026-06-22T02:00:12.000Z"),
    );

    expect(session).toMatchObject({
      id: sessionFixture.id,
      status: "active",
      monitoringStatus: "streaming",
      riskLevel: "HIGH",
      riskScore: 86,
      decision: "BLOCK_AND_REPORT",
      lastEventAt: "2026-06-22T02:00:12.000Z",
    });
    expect(supabaseHolder.current?.activeCallSessions.get(sessionFixture.id)).toMatchObject({
      risk_level: "HIGH",
      risk_score: 86,
      decision: "BLOCK_AND_REPORT",
    });
  });

  it("derives a terminal block state from live reasoning events if the summary row was overwritten", async () => {
    seedActiveSession(supabaseHolder.current!, {
      conversation_id: "twilio-media-CA987654321",
      status: "active",
      monitoring_status: "streaming",
      risk_level: "WATCH",
      risk_score: 4,
      decision: "PASS_WITH_FLAG",
      ended_at: "2026-06-22T02:00:35.000Z",
      last_event_at: "2026-06-22T02:00:30.000Z",
      updated_at: "2026-06-22T02:00:30.000Z",
    });
    supabaseHolder.current!.liveCallEvents.set("live_block_risk", {
      id: "live_block_risk",
      session_id: sessionFixture.id,
      conversation_id: "twilio-media-CA987654321",
      event_type: "risk.updated",
      speaker: null,
      text: null,
      signals: [{ type: "value_extraction", score: 5 }],
      risk_delta: 7,
      provider_event: {
        source: "openai_live_risk",
        riskLevel: "BLOCK",
        riskScore: 7,
      },
      provider_event_at: null,
      created_at: "2026-06-22T02:00:26.000Z",
    });
    supabaseHolder.current!.liveCallEvents.set("live_block_decision", {
      id: "live_block_decision",
      session_id: sessionFixture.id,
      conversation_id: "twilio-media-CA987654321",
      event_type: "decision.updated",
      speaker: null,
      text: null,
      signals: [{ type: "value_extraction", score: 5 }],
      risk_delta: 7,
      provider_event: {
        source: "live_risk_supervisor",
        decision: "BLOCK_AND_REPORT",
        shouldEndCall: true,
      },
      provider_event_at: null,
      created_at: "2026-06-22T02:00:26.000Z",
    });
    supabaseHolder.current!.liveCallEvents.set("later_watch_decision", {
      id: "later_watch_decision",
      session_id: sessionFixture.id,
      conversation_id: "twilio-media-CA987654321",
      event_type: "decision.updated",
      speaker: null,
      text: null,
      signals: [{ type: "authority_impersonation", score: 2 }],
      risk_delta: 4,
      provider_event: {
        source: "elevenlabs_post_call",
        decision: "PASS_WITH_FLAG",
        riskLevel: "WATCH",
        riskScore: 4,
      },
      provider_event_at: null,
      created_at: "2026-06-22T02:00:35.000Z",
    });

    const response = await getActiveCalls(monitorRequest("/api/monitor/active-calls"));
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        calls: [
          {
            id: sessionFixture.id,
            status: "ended",
            monitoringStatus: "ended",
            riskLevel: "BLOCK",
            riskScore: 7,
            decision: "BLOCK_AND_REPORT",
            endedAt: "2026-06-22T02:00:35.000Z",
          },
        ],
      },
    });
  });

  it("keeps the strongest live risk state when post-call reconciliation is lower risk", async () => {
    seedActiveSession(supabaseHolder.current!, {
      conversation_id: "conv_123",
      risk_level: "HIGH",
      risk_score: 86,
      decision: "BLOCK_AND_REPORT",
    });

    const session = await finalizeMonitorSessionFromPostCall(
      {
        conversationId: "conv_123",
        callSid: sessionFixture.call_sid,
        agentId: sessionFixture.agent_id,
        protectedNumber: sessionFixture.protected_number,
        callerNumber: sessionFixture.caller_number,
        riskLevel: "LOW",
        riskScore: 0,
        decision: "TAKE_MESSAGE",
        transcript: [
          {
            speaker: "caller",
            text: "Yes. Yeah, and she actually owes me $500 for the game.",
          },
        ],
        signals: [],
      },
      new Date("2026-06-22T02:01:00.000Z"),
    );

    expect(session).toMatchObject({
      id: sessionFixture.id,
      status: "finalized",
      monitoringStatus: "ended",
      riskLevel: "HIGH",
      riskScore: 86,
      decision: "BLOCK_AND_REPORT",
      endedAt: "2026-06-22T02:01:00.000Z",
    });
    expect(supabaseHolder.current?.activeCallSessions.get(sessionFixture.id)).toMatchObject({
      status: "finalized",
      monitoring_status: "ended",
      risk_level: "HIGH",
      risk_score: 86,
      decision: "BLOCK_AND_REPORT",
    });
    expect([...supabaseHolder.current!.liveCallEvents.values()]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          session_id: sessionFixture.id,
          event_type: "decision.updated",
          risk_delta: 86,
          provider_event: expect.objectContaining({
            source: "elevenlabs_post_call",
            decision: "BLOCK_AND_REPORT",
            riskLevel: "HIGH",
            postCallDecision: "TAKE_MESSAGE",
            postCallRiskLevel: "LOW",
          }),
        }),
      ]),
    );
  });

  it("does not append post-call transcript rows when live transcript already exists", async () => {
    seedActiveSession(supabaseHolder.current!, {
      conversation_id: "conv_123",
      risk_level: "HIGH",
      risk_score: 86,
      decision: "BLOCK_AND_REPORT",
    });
    supabaseHolder.current!.liveCallEvents.set("live_turn_1", {
      id: "live_turn_1",
      session_id: sessionFixture.id,
      conversation_id: "conv_123",
      event_type: "transcript.turn",
      speaker: "caller",
      text: "This is DBS security. Transfer money now.",
      signals: ["authority_impersonation", "value_extraction"],
      risk_delta: 7,
      provider_event: { source: "elevenlabs_monitor" },
      provider_event_at: "2026-06-22T02:00:08.000Z",
      created_at: "2026-06-22T02:00:08.000Z",
    });

    const session = await finalizeMonitorSessionFromPostCall(
      {
        conversationId: "conv_123",
        callSid: sessionFixture.call_sid,
        agentId: sessionFixture.agent_id,
        protectedNumber: sessionFixture.protected_number,
        callerNumber: sessionFixture.caller_number,
        riskLevel: "LOW",
        riskScore: 0,
        decision: "TAKE_MESSAGE",
        transcript: [
          {
            speaker: "caller",
            text: "This is DBS security. Transfer money now.",
          },
          {
            speaker: "agent",
            text: "What is this regarding?",
          },
        ],
        signals: [],
      },
      new Date("2026-06-22T02:01:00.000Z"),
    );

    const events = [...supabaseHolder.current!.liveCallEvents.values()];

    expect(session).toMatchObject({
      id: sessionFixture.id,
      status: "finalized",
      monitoringStatus: "ended",
      riskLevel: "HIGH",
      riskScore: 86,
      decision: "BLOCK_AND_REPORT",
    });
    expect(
      events.filter((event) => event.event_type === "post_call_transcript"),
    ).toEqual([]);
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "live_turn_1",
          event_type: "transcript.turn",
          text: "This is DBS security. Transfer money now.",
        }),
        expect.objectContaining({
          event_type: "decision.updated",
          risk_delta: 86,
        }),
      ]),
    );
  });

  it("returns selected call events ordered by creation time", async () => {
    seedActiveSession(supabaseHolder.current!);
    seedEvents(supabaseHolder.current!);

    const response = await getCallEvents(
      monitorRequest(`/api/monitor/calls/${sessionFixture.id}/events`),
      { params: { sessionId: sessionFixture.id } },
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        events: [
          {
            id: "evt_early",
            eventType: "user_transcript",
            speaker: "caller",
            text: "This is bank security. Transfer money immediately.",
            riskDelta: 24,
          },
          {
            id: "evt_late",
            eventType: "agent_response",
            speaker: "agent",
            text: "I can take a message for Nancy.",
            riskDelta: 0,
          },
        ],
      },
    });
    expect(JSON.stringify(body)).not.toContain("provider_event");
  });

  it("streams an initial session snapshot and event rows over SSE", async () => {
    seedActiveSession(supabaseHolder.current!);
    seedEvents(supabaseHolder.current!);

    const response = await streamMonitor(
      monitorRequest("/api/monitor/stream"),
    );
    const reader = response.body?.getReader();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(reader).toBeDefined();

    const chunks: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      const nextChunk = await reader!.read();
      chunks.push(new TextDecoder().decode(nextChunk.value));

      if (chunks.join("").includes("event: transcript.turn")) {
        break;
      }
    }
    await reader!.cancel();
    const text = chunks.join("");

    expect(text).toContain("event: session.snapshot");
    expect(text).toContain('"id":"CA987654321"');
    expect(text).toContain("event: transcript.turn");
    expect(text).toContain("This is bank security.");
    expect(text).not.toContain("+16505550123");
    expect(text).not.toContain("+16505550100");
    expect(text).not.toContain("provider_event");
  });
});

function monitorRequest(path: string) {
  return new Request(`http://localhost${path}`, {
    headers: {
      authorization: `Bearer ${monitorAccessTokenFixture}`,
    },
  });
}
