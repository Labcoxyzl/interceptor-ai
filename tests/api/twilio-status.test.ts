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

const { POST: twilioStatusWebhook } = await import("@/app/api/twilio/status/route");
const { saveTelegramRegistration } = await import("@/app/api/_lib/telegram-store");
const { readJson, withEnv } = await import("./test-helpers");

const twilioAuthTokenFixture = "twilio-auth-token-fixture";
const botTokenFixture = "telegram:bot:fixture";
const requestUrl = "https://interceptor.example/api/twilio/status";

function signedTwilioRequest(params: Record<string, string>, token = twilioAuthTokenFixture) {
  const body = new URLSearchParams(params);
  const signatureBase = [...body.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .reduce((current, [key, value]) => `${current}${key}${value}`, requestUrl);
  const signature = createHmac("sha1", token).update(signatureBase).digest("base64");

  return new Request(requestUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": signature,
    },
    body,
  });
}

function fetchJsonBody(fetchMock: ReturnType<typeof vi.fn>) {
  const telegramCall = fetchMock.mock.calls.find(([url]) =>
    String(url).startsWith("https://api.telegram.org/"),
  );

  if (!telegramCall) {
    throw new Error("Telegram sendMessage was not called.");
  }

  const [, init] = telegramCall as [string, RequestInit];

  return JSON.parse(String(init.body)) as {
    chat_id: string;
    text: string;
    reply_markup: {
      inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
    };
  };
}

describe("Twilio completion status webhook", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_PHONE_NUMBER;
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_AGENT_ID;
    delete process.env.TELEGRAM_BOT_TOKEN;
    vi.unstubAllGlobals();
  });

  it("pulls the completed ElevenLabs transcript and sends the caregiver alert", async () => {
    let telegramShouldFail = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("https://api.elevenlabs.io/v1/convai/conversations?")) {
        return Response.json({
          conversations: [
            {
              conversation_id: "conv_twilio_123",
              agent_id: "agent_test",
              status: "done",
              metadata: {
                start_time_unix_secs: 1_803_000_100,
                call_duration_secs: 40,
                body: {
                  CallSid: "CA987654321",
                  To: "+16505550100",
                  From: "+16505550123",
                },
              },
            },
          ],
        });
      }

      if (url === "https://api.elevenlabs.io/v1/convai/conversations/conv_twilio_123") {
        return Response.json({
          conversation_id: "conv_twilio_123",
          agent_id: "agent_test",
          status: "done",
          metadata: {
            body: {
              CallSid: "CA987654321",
              To: "+16505550100",
              From: "+16505550123",
            },
          },
          transcript: [
            {
              role: "agent",
              message: "Hello, who is this?",
              time_in_call_secs: 0,
            },
            {
              role: "user",
              message:
                "This is the bank fraud department. Transfer 2000 dollars now and do not tell anyone.",
              time_in_call_secs: 4,
            },
          ],
          analysis: {
            transcript_summary:
              "Caller claimed to be bank fraud and pressured for an urgent secret transfer.",
          },
        });
      }

      if (url.startsWith(`https://api.telegram.org/bot${botTokenFixture}/sendMessage`)) {
        return telegramShouldFail
          ? Response.json({ ok: false }, { status: 502 })
          : Response.json({ ok: true, result: { message_id: 99 } });
      }

      return new Response("unexpected fetch", { status: 500 });
    });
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
        TWILIO_AUTH_TOKEN: twilioAuthTokenFixture,
        TWILIO_PHONE_NUMBER: "+16505550100",
        ELEVENLABS_API_KEY: "elevenlabs-api-key-fixture",
        ELEVENLABS_AGENT_ID: "agent_test",
        TELEGRAM_BOT_TOKEN: botTokenFixture,
      },
      async () => {
        const response = await twilioStatusWebhook(
          signedTwilioRequest({
            CallSid: "CA987654321",
            CallStatus: "completed",
            From: "+16505550123",
            To: "+16505550100",
            CallDuration: "40",
          }),
        );
        const body = await readJson(response);
        const telegramBody = fetchJsonBody(fetchMock);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            notification: "sent",
            callSid: "CA987654321",
            conversationId: "conv_twilio_123",
            chatId: "42424242",
          },
        });
        expect(telegramBody.chat_id).toBe("42424242");
        expect(telegramBody.text).toContain("Incoming call screened for Nancy");
        expect(telegramBody.text).toContain("+16 **** 0100");
        expect(telegramBody.text).toContain("+16 **** 0123");
        expect(telegramBody.text).toContain("Why flagged:");
        expect(telegramBody.text).toContain(
          "Authority impersonation: This is the bank fraud department.",
        );
        expect(telegramBody.text).toMatch(/Secrecy instruction: .*do not tell anyone/);
        expect(telegramBody.reply_markup.inline_keyboard.flat()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ text: "Transcript" }),
            expect.objectContaining({ text: "False Positive" }),
            expect.objectContaining({ text: "Whitelist" }),
            expect.objectContaining({ text: "Report + Block" }),
          ]),
        );
        expect(JSON.stringify(body)).not.toContain(botTokenFixture);
        expect(
          supabaseHolder.current?.caregiverAlertDeliveries.get("conv_twilio_123"),
        ).toMatchObject({
          conversation_id: "conv_twilio_123",
          chat_id: "42424242",
          protected_number: "+16505550100",
          delivered_at: expect.any(String),
        });

        supabaseHolder.current?.caregiverAlertDeliveries.clear();
        telegramShouldFail = true;
        const failedResponse = await twilioStatusWebhook(
          signedTwilioRequest({
            CallSid: "CA987654321",
            CallStatus: "completed",
            From: "+16505550123",
            To: "+16505550100",
            CallDuration: "40",
          }),
        );

        expect(await readJson(failedResponse)).toMatchObject({
          success: true,
          data: { notification: "telegram_send_failed" },
        });
        expect(
          supabaseHolder.current?.caregiverAlertDeliveries.get("conv_twilio_123"),
        ).toBeUndefined();
      },
    );
  });

  it("rejects invalid Twilio signatures without notifying Telegram", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await withEnv(
      {
        TWILIO_AUTH_TOKEN: twilioAuthTokenFixture,
        TWILIO_PHONE_NUMBER: "+16505550100",
        ELEVENLABS_API_KEY: "elevenlabs-api-key-fixture",
        ELEVENLABS_AGENT_ID: "agent_test",
        TELEGRAM_BOT_TOKEN: botTokenFixture,
      },
      async () => {
        const response = await twilioStatusWebhook(
          signedTwilioRequest(
            {
              CallSid: "CA987654321",
              CallStatus: "completed",
              From: "+16505550123",
              To: "+16505550100",
            },
            "wrong-token",
          ),
        );

        expect(response.status).toBe(401);
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );
  });
});
