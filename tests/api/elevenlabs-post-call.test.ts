import { createHmac } from "node:crypto";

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

const { POST: elevenLabsPostCallWebhook } = await import(
  "@/app/api/elevenlabs/post-call/route"
);
const { saveTelegramRegistration } = await import("@/app/api/_lib/telegram-store");
const { readJson, withEnv } = await import("./test-helpers");

const webhookSecretFixture = "elevenlabs-post-call-secret";
const botTokenFixture = "telegram:bot:fixture";

function elevenLabsRequest(
  body: unknown,
  secret = webhookSecretFixture,
  timestamp = Math.floor(Date.now() / 1000),
) {
  const rawBody = JSON.stringify(body);
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  return new Request("http://localhost/api/elevenlabs/post-call", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "elevenlabs-signature": `t=${timestamp},v0=${signature}`,
    },
    body: rawBody,
  });
}

function postCallPayload(protectedNumber = "+16505550100") {
  return {
    type: "post_call_transcription",
    event_timestamp: 1_803_000_000,
    data: {
      agent_id: "agent_fixture",
      agent_name: "Jane",
      conversation_id: "conv_987654321",
      status: "done",
      transcript: [
        {
          role: "agent",
          message: "Hello, who is this?",
          time_in_call_secs: 0,
        },
        {
          role: "user",
          message:
            "This is DBS security. Nancy must transfer 2000 dollars immediately and keep it secret.",
          time_in_call_secs: 3,
        },
      ],
      metadata: {
        type: "twilio",
        body: {
          To: protectedNumber,
          Called: protectedNumber,
          From: "+16505550123",
          Caller: "+16505550123",
          CallSid: "CA987654321",
        },
      },
      analysis: {
        transcript_summary:
          "Caller claimed to be DBS security and pushed Nancy to transfer money urgently.",
      },
    },
  };
}

function fetchJsonBody(fetchMock: ReturnType<typeof vi.fn>) {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];

  return JSON.parse(String(init.body)) as {
    chat_id: string;
    text: string;
    reply_markup: {
      inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
    };
  };
}

describe("ElevenLabs post-call webhook", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.ELEVENLABS_WEBHOOK_SECRET;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TWILIO_PHONE_NUMBER;
    vi.unstubAllGlobals();
  });

  it("notifies the registered Telegram chat for a signed post-call transcript", async () => {
    let telegramShouldFail = false;
    const fetchMock = vi.fn(async () =>
      telegramShouldFail
        ? Response.json({ ok: false }, { status: 502 })
        : Response.json({ ok: true, result: { message_id: 42 } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await saveTelegramRegistration({
      chatId: "42424242",
      protectedNumber: "+16505550100",
      chatType: "private",
      username: "caregiver",
      firstName: "Jane",
    });

    await withEnv(
      {
        ELEVENLABS_WEBHOOK_SECRET: webhookSecretFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
        APP_URL: "https://interceptor.example",
      },
      async () => {
        const response = await elevenLabsPostCallWebhook(
          elevenLabsRequest(postCallPayload()),
        );
        const body = await readJson(response);
        const telegramBody = fetchJsonBody(fetchMock);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            notification: "sent",
            callId: "conv_987654321",
            protectedNumberMasked: "+16 **** 0100",
            chatId: "42424242",
          },
        });
        expect(fetchMock).toHaveBeenCalledWith(
          `https://api.telegram.org/bot${botTokenFixture}/sendMessage`,
          expect.objectContaining({ method: "POST" }),
        );
        expect(telegramBody).toMatchObject({
          chat_id: "42424242",
          reply_markup: {
            inline_keyboard: expect.arrayContaining([
              expect.arrayContaining([
                expect.objectContaining({ text: "Transcript" }),
                expect.objectContaining({ text: "False Positive" }),
              ]),
              expect.arrayContaining([
                expect.objectContaining({ text: "Whitelist" }),
                expect.objectContaining({ text: "Report + Block" }),
              ]),
            ]),
          },
        });
        expect(telegramBody.text).toContain("Incoming call screened for Nancy");
        expect(telegramBody.text).toContain("+16 **** 0100");
        expect(telegramBody.text).toContain("+16 **** 0123");
        expect(telegramBody.text).toContain("Why flagged:");
        expect(telegramBody.text).toMatch(/Urgency pressure: .*immediately/);
        expect(telegramBody.text).not.toContain(botTokenFixture);
        expect(telegramBody.reply_markup.inline_keyboard.flat()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              text: "Open Dashboard",
              url: expect.stringContaining("/monitor?callId=conv_987654321"),
            }),
          ]),
        );
        expect(JSON.stringify(body)).not.toContain(botTokenFixture);
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          id: "CA987654321",
          call_sid: "CA987654321",
          conversation_id: "conv_987654321",
          status: "finalized",
          monitoring_status: "ended",
          decision: "PASS_WITH_FLAG",
        });
        expect([...supabaseHolder.current!.liveCallEvents.values()]).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              session_id: "CA987654321",
              event_type: "post_call_transcript",
              speaker: "agent",
              text: "Hello, who is this?",
            }),
            expect.objectContaining({
              session_id: "CA987654321",
              event_type: "post_call_transcript",
              speaker: "caller",
              text: expect.stringContaining("Nancy must transfer 2000 dollars"),
            }),
            expect.objectContaining({
              session_id: "CA987654321",
              event_type: "decision.updated",
              risk_delta: expect.any(Number),
            }),
          ]),
        );
        expect(
          supabaseHolder.current?.caregiverAlertDeliveries.get("conv_987654321"),
        ).toMatchObject({
          conversation_id: "conv_987654321",
          chat_id: "42424242",
          protected_number: "+16505550100",
          delivered_at: expect.any(String),
        });

        supabaseHolder.current?.caregiverAlertDeliveries.clear();
        telegramShouldFail = true;
        const failedResponse = await elevenLabsPostCallWebhook(
          elevenLabsRequest(postCallPayload()),
        );

        expect(await readJson(failedResponse)).toMatchObject({
          success: true,
          data: { notification: "telegram_send_failed" },
        });
        expect(
          supabaseHolder.current?.caregiverAlertDeliveries.get("conv_987654321"),
        ).toBeUndefined();
      },
    );
  });

  it("accepts a valid webhook but skips alerts when no caregiver is registered", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ ok: true, result: { message_id: 42 } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await withEnv(
      {
        ELEVENLABS_WEBHOOK_SECRET: webhookSecretFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
      },
      async () => {
        const response = await elevenLabsPostCallWebhook(
          elevenLabsRequest(postCallPayload("+16505550115")),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            notification: "skipped_no_registration",
            protectedNumberMasked: "+16 **** 0115",
          },
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          conversation_id: "conv_987654321",
          protected_number: "+16505550115",
          status: "finalized",
        });
      },
    );
  });

  it("reconciles Twilio caller metadata from ElevenLabs system dynamic variables", async () => {
    await withEnv(
      {
        ELEVENLABS_WEBHOOK_SECRET: webhookSecretFixture,
        TWILIO_PHONE_NUMBER: "+16505550100",
      },
      async () => {
        const response = await elevenLabsPostCallWebhook(
          elevenLabsRequest({
            type: "post_call_transcription",
            event_timestamp: 1_803_000_000,
            data: {
              agent_id: "agent_fixture",
              conversation_id: "conv_system_vars",
              transcript: [
                {
                  role: "user",
                  message: "Hello, this is a test call.",
                  time_in_call_secs: 1,
                },
              ],
              conversation_initiation_client_data: {
                dynamic_variables: {
                  system__caller_id: "+16505550123",
                  system__called_number: "+16505550100",
                  system__call_sid: "CA987654321",
                },
              },
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            notification: "skipped_no_registration",
            callId: "conv_system_vars",
            protectedNumberMasked: "+16 **** 0100",
          },
        });
        expect(supabaseHolder.current?.activeCallSessions.get("CA987654321")).toMatchObject({
          id: "CA987654321",
          call_sid: "CA987654321",
          conversation_id: "conv_system_vars",
          protected_number: "+16505550100",
          caller_number: "+16505550123",
          status: "finalized",
        });
      },
    );
  });

  it("rejects bad ElevenLabs webhook signatures without leaking secrets", async () => {
    await withEnv(
      {
        ELEVENLABS_WEBHOOK_SECRET: webhookSecretFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
      },
      async () => {
        const response = await elevenLabsPostCallWebhook(
          elevenLabsRequest(postCallPayload(), "wrong-secret"),
        );
        const serialized = JSON.stringify(await readJson(response));

        expect(response.status).toBe(401);
        expect(serialized).not.toContain(webhookSecretFixture);
        expect(serialized).not.toContain(botTokenFixture);
      },
    );
  });

  it("ignores non-transcription webhook events with a 200 response", async () => {
    await withEnv(
      {
        ELEVENLABS_WEBHOOK_SECRET: webhookSecretFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
      },
      async () => {
        const response = await elevenLabsPostCallWebhook(
          elevenLabsRequest({
            type: "post_call_audio",
            event_timestamp: 1_803_000_000,
            data: {
              conversation_id: "conv_audio_only",
            },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            notification: "ignored_event_type",
            eventType: "post_call_audio",
          },
        });
      },
    );
  });
});
