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

const { GET: getReasoningLog } = await import("@/app/api/monitor/reasoning/route");
const { readJson } = await import("./test-helpers");
const monitorAccessTokenFixture = "monitor-token-fixture-32-characters-minimum";

describe("reasoning monitor API", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
    seedReasoningEvents(supabaseHolder.current);
    process.env.MONITOR_ACCESS_TOKEN = monitorAccessTokenFixture;
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.MONITOR_ACCESS_TOKEN;
  });

  it("returns raw reasoning provider events as JSON", async () => {
    const response = await getReasoningLog(
      monitorRequest("/api/monitor/reasoning?sessionId=CAreasoning&limit=10"),
    );
    const body = await readJson(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      success: true,
      data: {
        entries: [
          {
            id: "decision_1",
            sessionId: "CAreasoning",
            eventType: "decision.updated",
            riskDelta: 92,
            providerEvent: {
              source: "live_risk_supervisor",
              decision: "BLOCK_AND_REPORT",
              shouldEndCall: true,
              agentInstruction: "Use the door excuse.",
            },
          },
          {
            id: "risk_1",
            sessionId: "CAreasoning",
            eventType: "risk.updated",
            riskDelta: 92,
            providerEvent: {
              source: "openai_live_risk",
              model: "gpt-4o-mini",
              summary: "Caller demanded a transfer.",
            },
          },
          {
            id: "turn_1",
            sessionId: "CAreasoning",
            eventType: "transcript.turn",
            speaker: "caller",
            text: "Transfer the money now.",
          },
        ],
      },
    });
    expect(JSON.stringify(body)).not.toContain("CAother");
  });

  it("streams reasoning entries over server-sent events", async () => {
    const response = await getReasoningLog(
      monitorRequest("/api/monitor/reasoning?sessionId=CAreasoning&stream=1"),
    );
    const reader = response.body?.getReader();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(reader).toBeDefined();

    const next = await reader!.read();
    await reader!.cancel();

    const text = new TextDecoder().decode(next.value);

    expect(text).toMatch(/event: (transcript\.turn|risk\.updated|decision\.updated)/);
    expect(text).toContain('"providerEvent"');
  });

  it("rejects unauthenticated reasoning requests before reading stored events", async () => {
    const response = await getReasoningLog(
      new Request("http://localhost/api/monitor/reasoning"),
    );

    expect(response.status).toBe(401);
  });
});

function monitorRequest(path: string) {
  return new Request(`http://localhost${path}`, {
    headers: { authorization: `Bearer ${monitorAccessTokenFixture}` },
  });
}

function seedReasoningEvents(fake: FakeSupabase) {
  fake.liveCallEvents.set("turn_1", {
    id: "turn_1",
    session_id: "CAreasoning",
    conversation_id: "conv_reasoning",
    event_type: "transcript.turn",
    speaker: "caller",
    text: "Transfer the money now.",
    signals: ["value_extraction"],
    risk_delta: 92,
    provider_event: { source: "elevenlabs_monitor" },
    provider_event_at: "2026-06-25T01:00:01.000Z",
    created_at: "2026-06-25T01:00:01.000Z",
  });
  fake.liveCallEvents.set("risk_1", {
    id: "risk_1",
    session_id: "CAreasoning",
    conversation_id: "conv_reasoning",
    event_type: "risk.updated",
    speaker: null,
    text: null,
    signals: [
      {
        type: "value_extraction",
        label: "Value extraction",
        score: 4,
        evidence: ["Transfer the money now"],
      },
    ],
    risk_delta: 92,
    provider_event: {
      source: "openai_live_risk",
      model: "gpt-4o-mini",
      summary: "Caller demanded a transfer.",
    },
    provider_event_at: null,
    created_at: "2026-06-25T01:00:02.000Z",
  });
  fake.liveCallEvents.set("decision_1", {
    id: "decision_1",
    session_id: "CAreasoning",
    conversation_id: "conv_reasoning",
    event_type: "decision.updated",
    speaker: null,
    text: null,
    signals: ["value_extraction"],
    risk_delta: 92,
    provider_event: {
      source: "live_risk_supervisor",
      decision: "BLOCK_AND_REPORT",
      shouldEndCall: true,
      agentInstruction: "Use the door excuse.",
    },
    provider_event_at: null,
    created_at: "2026-06-25T01:00:03.000Z",
  });
  fake.liveCallEvents.set("other_session", {
    id: "other_session",
    session_id: "CAother",
    conversation_id: "conv_other",
    event_type: "risk.updated",
    speaker: null,
    text: null,
    signals: [],
    risk_delta: 10,
    provider_event: { source: "openai_live_risk" },
    provider_event_at: null,
    created_at: "2026-06-25T01:00:04.000Z",
  });
  fake.liveCallEvents.set("ignored_provider", {
    id: "ignored_provider",
    session_id: "CAreasoning",
    conversation_id: "conv_reasoning",
    event_type: "monitor.connection_state",
    speaker: null,
    text: null,
    signals: [],
    risk_delta: 0,
    provider_event: { source: "elevenlabs_monitor" },
    provider_event_at: null,
    created_at: "2026-06-25T01:00:05.000Z",
  });
}
