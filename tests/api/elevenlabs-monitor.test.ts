import { describe, expect, it } from "vitest";

import {
  extractElevenLabsMonitorIdempotencyKey,
  normalizeElevenLabsMonitorEvent,
  type NormalizedElevenLabsMonitorEvent,
} from "@/integrations/elevenlabs-monitor";

describe("ElevenLabs monitor event normalization", () => {
  it("normalizes final caller transcript events and classifies per-turn risk", () => {
    const normalized = normalizeElevenLabsMonitorEvent({
      type: "user_transcript.final",
      conversation_id: "conv_live_123",
      event_id: "evt_user_final_1",
      text: "This is Mei from the clinic confirming Nancy's appointment tomorrow.",
      timestamp: 1_803_000_000,
      time_in_call_secs: 4.25,
    });
    const transcript = expectTranscriptEvent(normalized);

    expect(transcript).toMatchObject({
      kind: "transcript",
      eventType: "transcript.turn",
      conversationId: "conv_live_123",
      providerEventId: "evt_user_final_1",
      idempotencyKey: "elevenlabs-monitor:conv_live_123:evt_user_final_1",
      speaker: "caller",
      text: "This is Mei from the clinic confirming Nancy's appointment tomorrow.",
      isFinal: true,
      providerEventAt: "2027-02-19T01:20:00.000Z",
      timeInCallSecs: 4.25,
      riskDelta: 0,
    });
    expect(transcript.risk?.riskLevel).toBe("LOW");
    expect(transcript.decision?.decision).toBe("TAKE_MESSAGE");
    expect(transcript.signals).toEqual([]);
  });

  it("normalizes partial caller transcripts from nested user_transcript payloads", () => {
    const normalized = normalizeElevenLabsMonitorEvent({
      conversation_id: "conv_live_nested",
      event_id: "evt_partial_1",
      user_transcript: {
        message: "I am calling from the bank fraud",
        is_final: false,
      },
      source: "user",
      time_in_call_secs: 9,
    });
    const transcript = expectTranscriptEvent(normalized);

    expect(transcript).toMatchObject({
      kind: "transcript",
      conversationId: "conv_live_nested",
      speaker: "caller",
      text: "I am calling from the bank fraud",
      isFinal: false,
      timeInCallSecs: 9,
    });
  });

  it("normalizes agent response events without caller risk scoring", () => {
    const normalized = normalizeElevenLabsMonitorEvent({
      type: "agent_response",
      data: {
        conversation_id: "conv_live_agent",
        event_id: "evt_agent_1",
        message: "I can take a message for Nancy while I verify the request.",
        role: "agent",
        time_in_call_secs: 6,
      },
    });
    const transcript = expectTranscriptEvent(normalized);

    expect(transcript).toMatchObject({
      kind: "transcript",
      eventType: "transcript.turn",
      conversationId: "conv_live_agent",
      providerEventId: "evt_agent_1",
      speaker: "agent",
      text: "I can take a message for Nancy while I verify the request.",
      isFinal: true,
      signals: [],
      riskDelta: 0,
    });
    expect(transcript.risk).toBeNull();
    expect(transcript.decision).toBeNull();
  });

  it("keeps typed unknown provider events as metadata and ignores empty drift", () => {
    expect(
      normalizeElevenLabsMonitorEvent({
        type: "monitor.connection_state",
        conversation_id: "conv_live_meta",
        event_id: "evt_meta_1",
        state: "connected",
      }),
    ).toMatchObject({
      kind: "provider",
      eventType: "provider.event",
      conversationId: "conv_live_meta",
      providerEventId: "evt_meta_1",
      idempotencyKey: "elevenlabs-monitor:conv_live_meta:evt_meta_1",
      providerEvent: expect.objectContaining({
        type: "monitor.connection_state",
      }),
    });

    expect(normalizeElevenLabsMonitorEvent({ heartbeat: true })).toBeNull();
    expect(normalizeElevenLabsMonitorEvent(null)).toBeNull();
  });

  it("extracts stable duplicate keys from top-level or nested provider ids", () => {
    expect(
      extractElevenLabsMonitorIdempotencyKey({
        conversation_id: "conv_dup",
        event_id: "evt_dup",
      }),
    ).toBe("elevenlabs-monitor:conv_dup:evt_dup");

    expect(
      extractElevenLabsMonitorIdempotencyKey({
        data: {
          conversation_id: "conv_dup",
          id: "evt_nested",
        },
      }),
    ).toBe("elevenlabs-monitor:conv_dup:evt_nested");
  });

  it("classifies scam caller turns with deterministic risk signals", () => {
    const normalized = normalizeElevenLabsMonitorEvent({
      type: "user_transcript",
      conversation_id: "conv_live_scam",
      event_id: "evt_scam_1",
      message:
        "I am Inspector Muthu from the police. Your NRIC is linked to money laundering. Open your banking app now and PayNow your balance to the MAS holding account immediately. Do not tell your family. Share OTP 123456.",
      role: "user",
    });
    const transcript = expectTranscriptEvent(normalized);

    expect(transcript).toMatchObject({
      kind: "transcript",
      speaker: "caller",
      risk: {
        riskLevel: "BLOCK",
        color: "red",
      },
      decision: {
        decision: "BLOCK_AND_REPORT",
      },
    });
    expect(transcript.signals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "authority_impersonation" }),
        expect.objectContaining({ type: "urgency_pressure" }),
        expect.objectContaining({ type: "value_extraction" }),
        expect.objectContaining({ type: "secrecy_instruction" }),
      ]),
    );
    expect(transcript.riskDelta).toBeGreaterThan(0);
  });
});

function expectTranscriptEvent(
  event: NormalizedElevenLabsMonitorEvent | null,
) {
  expect(event?.kind).toBe("transcript");

  if (!event || event.kind !== "transcript") {
    throw new Error("Expected normalized monitor event to be a transcript.");
  }

  return event;
}
