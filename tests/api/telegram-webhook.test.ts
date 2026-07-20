import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSupabaseClient, type FakeSupabase } from "./fake-supabase";

// Hoisted holder so the mocked module resolves the per-test fake client lazily.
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

const { GET: telegramRegistrationStatus } = await import(
  "@/app/api/telegram/registration/route"
);
const { POST: telegramWebhook } = await import("@/app/api/telegram/webhook/route");
const { sendTelegramCaregiverAlert } = await import("@/integrations/telegram");
const { jsonRequest, readJson, withEnv } = await import("./test-helpers");

const webhookTokenFixture = ["telegram", "webhook", "fixture"].join("-");

function fake(): FakeSupabase {
  if (!supabaseHolder.current) {
    throw new Error("Fake Supabase client was not initialized.");
  }
  return supabaseHolder.current;
}

function seedCaregiverAlertDelivery(conversationId: string, chatId = "42424242") {
  fake().caregiverAlertDeliveries.set(conversationId, {
    conversation_id: conversationId,
    chat_id: chatId,
    protected_number: "+16505550100",
    delivered_at: "2026-06-24T17:00:02.000Z",
  });
}

async function withTelegramSecret(run: () => Promise<void>) {
  await withEnv({ TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture }, run);
}

function telegramRequest(text: string, init?: RequestInit) {
  return jsonRequest(
    "/api/telegram/webhook",
    {
      update_id: 1001,
      message: {
        message_id: 11,
        date: 1_803_000_000,
        text,
        chat: {
          id: 42424242,
          type: "private",
          username: "caregiver",
          first_name: "Jane",
        },
      },
    },
    {
      headers: {
        "x-telegram-bot-api-secret-token": webhookTokenFixture,
        ...init?.headers,
      },
    },
  );
}

function telegramCallbackRequest(data: string, init?: RequestInit) {
  return jsonRequest(
    "/api/telegram/webhook",
    {
      update_id: 1002,
      callback_query: {
        id: "callback-123",
        data,
        from: {
          id: 445566,
          is_bot: false,
          first_name: "Caregiver",
          username: "caregiver",
        },
        message: {
          message_id: 12,
          date: 1_803_000_001,
          chat: {
            id: 42424242,
            type: "private",
            username: "caregiver",
            first_name: "Jane",
          },
        },
      },
    },
    {
      headers: {
        "x-telegram-bot-api-secret-token": webhookTokenFixture,
        ...init?.headers,
      },
    },
  );
}

describe("Telegram setup webhook", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.TELEGRAM_WEBHOOK_SECRET;
    vi.unstubAllGlobals();
  });

  it("registers chat id and protected number from /setup", async () => {
    await withTelegramSecret(async () => {
      const response = await telegramWebhook(telegramRequest("/setup +1 650 555 0100"));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        method: "sendMessage",
        chat_id: 42424242,
        text: expect.stringContaining("Protected number saved"),
      });
      expect(JSON.stringify(body)).toContain("+16 **** 0100");
      expect(fake().registrations.get("42424242")).toMatchObject({
        chat_id: "42424242",
        protected_number: "+16505550100",
        chat_type: "private",
        username: "caregiver",
        first_name: "Jane",
      });
      expect(fake().pendingSetups.get("42424242")).toBeUndefined();
    });
  });

  it("registers chat id and protected number from /start deep link", async () => {
    await withTelegramSecret(async () => {
      const response = await telegramWebhook(telegramRequest("/start +1 650 555 0100"));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        method: "sendMessage",
        chat_id: 42424242,
        text: expect.stringContaining("Protected number saved"),
      });
      expect(fake().registrations.get("42424242")?.protected_number).toBe("+16505550100");
    });
  });

  it("supports /register as an alias for caregiver setup", async () => {
    await withTelegramSecret(async () => {
      const setupResponse = await telegramWebhook(telegramRequest("/register"));
      const numberResponse = await telegramWebhook(telegramRequest("+1 650 555 0101"));

      expect(setupResponse.status).toBe(200);
      expect(numberResponse.status).toBe(200);
      expect(fake().registrations.get("42424242")?.protected_number).toBe("+16505550101");
      expect(fake().pendingSetups.get("42424242")).toBeUndefined();
    });
  });

  it("supports /setup followed by the protected number", async () => {
    await withTelegramSecret(async () => {
      const setupResponse = await telegramWebhook(telegramRequest("/setup"));
      const numberResponse = await telegramWebhook(telegramRequest("+1 650 555 0101"));
      const setupBody = await readJson(setupResponse);
      const numberBody = await readJson(numberResponse);

      expect(setupResponse.status).toBe(200);
      expect(setupBody).toMatchObject({
        method: "sendMessage",
        chat_id: 42424242,
        text: expect.stringContaining("Send the protected number"),
      });
      expect(numberResponse.status).toBe(200);
      expect(numberBody).toMatchObject({
        method: "sendMessage",
        chat_id: 42424242,
        text: expect.stringContaining("Protected number saved"),
      });
      expect(fake().registrations.get("42424242")?.protected_number).toBe("+16505550101");
      expect(fake().pendingSetups.get("42424242")).toBeUndefined();
    });
  });

  it("answers /start and /help with setup instructions", async () => {
    await withTelegramSecret(async () => {
      const startResponse = await telegramWebhook(telegramRequest("/start"));
      const helpResponse = await telegramWebhook(telegramRequest("/help"));
      const startBody = await readJson(startResponse);
      const helpBody = await readJson(helpResponse);

      expect(startResponse.status).toBe(200);
      expect(startBody).toMatchObject({
        method: "sendMessage",
        chat_id: 42424242,
        text: expect.stringContaining("/setup +16505550100"),
      });
      expect(helpResponse.status).toBe(200);
      expect(helpBody).toMatchObject({
        method: "sendMessage",
        chat_id: 42424242,
        text: expect.stringContaining("/status"),
      });
    });
  });

  it("rejects invalid protected numbers without saving chat registration", async () => {
    await withTelegramSecret(async () => {
      const response = await telegramWebhook(telegramRequest("/setup call me maybe"));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        method: "sendMessage",
        chat_id: 42424242,
        text: expect.stringContaining("Use E.164 format"),
      });
      expect(fake().registrations.get("42424242")).toBeUndefined();
    });
  });

  it("requires the Telegram webhook secret header and does not leak secrets", async () => {
    const botTokenFixture = ["telegram", "bot", "fixture"].join(":");
    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
      },
      async () => {
        const response = await telegramWebhook(
          telegramRequest("/setup +1 650 555 0100", {
            headers: {
              "x-telegram-bot-api-secret-token": "wrong",
            },
          }),
        );
        const serialized = JSON.stringify(await readJson(response));

        expect(response.status).toBe(401);
        expect(serialized).not.toContain(webhookTokenFixture);
        expect(serialized).not.toContain(botTokenFixture);
      },
    );
  });

  it("rejects setup from a chat outside the configured caregiver allowlist", async () => {
    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_ALLOWED_CHAT_IDS: "112233",
      },
      async () => {
        const response = await telegramWebhook(
          telegramRequest("/setup +1 650 555 0100"),
        );

        expect(response.status).toBe(403);
        expect(fake().registrations.size).toBe(0);
      },
    );
  });

  it("fails closed in production when the caregiver allowlist is missing", async () => {
    await withEnv(
      {
        NODE_ENV: "production",
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_ALLOWED_CHAT_IDS: undefined,
      },
      async () => {
        const response = await telegramWebhook(
          telegramRequest("/setup +1 650 555 0100"),
        );

        expect(response.status).toBe(503);
        expect(fake().registrations.size).toBe(0);
      },
    );
  });

  it("reports the current registration status for the chat that asks", async () => {
    await withTelegramSecret(async () => {
      await telegramWebhook(telegramRequest("/setup +1 650 555 0100"));

      const response = await telegramRegistrationStatus(telegramRequest("/status"));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        success: true,
        data: {
          configured: true,
          chatId: "42424242",
          protectedNumberMasked: "+16 **** 0100",
        },
      });
    });
  });

  it("applies the caregiver allowlist to registration status requests", async () => {
    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_ALLOWED_CHAT_IDS: "112233",
      },
      async () => {
        const response = await telegramRegistrationStatus(
          telegramRequest("/status"),
        );

        expect(response.status).toBe(403);
      },
    );
  });

  it("allows local/test webhook processing when no Telegram webhook secret is configured", async () => {
    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: undefined,
        NODE_ENV: "test",
      },
      async () => {
        const response = await telegramWebhook(telegramRequest("/status", { headers: {} }));
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          method: "sendMessage",
          chat_id: 42424242,
        });
      },
    );
  });

  it("acknowledges caregiver callback actions from inline buttons", async () => {
    await withTelegramSecret(async () => {
      const response = await telegramWebhook(telegramCallbackRequest("fp:call_123"));
      const body = await readJson(response);

      expect(response.status).toBe(200);
      expect(body).toMatchObject({
        method: "answerCallbackQuery",
        callback_query_id: "callback-123",
        text: expect.stringContaining("False positive"),
      });
    });
  });

  it("sends the transcript when the transcript inline button is pressed", async () => {
    const botTokenFixture = ["123456", "telegram", "fixture"].join(":");
    const apiKeyFixture = ["elevenlabs", "fixture", "key"].join("-");
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const urlString = String(url);

      if (urlString.includes("/convai/conversations/conv_123")) {
        return Response.json({
          conversation_id: "conv_123",
          transcript: [
            {
              role: "agent",
              message: "Hello,who is this?",
            },
            {
              role: "user",
              message: "This is the bank. You must act immediately.",
            },
          ],
        });
      }

      return Response.json({
        ok: true,
        result: {
          message_id: 100,
        },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    seedCaregiverAlertDelivery("conv_123");

    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
        ELEVENLABS_API_KEY: apiKeyFixture,
      },
      async () => {
        const response = await telegramWebhook(telegramCallbackRequest("tx:conv_123"));
        const body = await readJson(response);
        const sendMessageBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
          chat_id: string;
          text: string;
        };

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          method: "answerCallbackQuery",
          callback_query_id: "callback-123",
          text: "Transcript sent.",
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
          "/convai/conversations/conv_123",
        );
        expect(sendMessageBody).toMatchObject({
          chat_id: "42424242",
        });
        expect(sendMessageBody.text).toContain("Call: conv_123");
        expect(sendMessageBody.text).toContain("Jane: Hello,who is this?");
        expect(sendMessageBody.text).toContain(
          "Caller: This is the bank. You must act immediately.",
        );
      },
    );
  });

  it("sends a stored monitor transcript when ElevenLabs lookup is unavailable", async () => {
    const botTokenFixture = ["123456", "telegram", "fixture"].join(":");
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const urlString = String(url);

      if (urlString.startsWith(`https://api.telegram.org/bot${botTokenFixture}/sendMessage`)) {
        return Response.json({
          ok: true,
          result: {
            message_id: 101,
          },
        });
      }

      throw new Error(`Unexpected fetch: ${urlString}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    seedCaregiverAlertDelivery("conv_stored");
    fake().liveCallEvents.set("evt-1", {
      id: "evt-1",
      session_id: "CA123",
      conversation_id: "conv_stored",
      event_type: "post_call_transcript",
      speaker: "agent",
      text: "Hello, who is this?",
      signals: [],
      risk_delta: 0,
      provider_event: null,
      provider_event_at: null,
      created_at: "2026-06-24T17:00:00.000Z",
    });
    fake().liveCallEvents.set("evt-2", {
      id: "evt-2",
      session_id: "CA123",
      conversation_id: "conv_stored",
      event_type: "post_call_transcript",
      speaker: "caller",
      text: "This is the bank. Transfer money now.",
      signals: [],
      risk_delta: 0,
      provider_event: null,
      provider_event_at: null,
      created_at: "2026-06-24T17:00:01.000Z",
    });

    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
        ELEVENLABS_API_KEY: undefined,
      },
      async () => {
        const response = await telegramWebhook(telegramCallbackRequest("tx:conv_stored"));
        const body = await readJson(response);
        const sendMessageBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
          chat_id: string;
          text: string;
        };

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          method: "answerCallbackQuery",
          callback_query_id: "callback-123",
          text: "Transcript sent.",
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(sendMessageBody).toMatchObject({
          chat_id: "42424242",
        });
        expect(sendMessageBody.text).toContain("Call: conv_stored");
        expect(sendMessageBody.text).toContain("Jane: Hello, who is this?");
        expect(sendMessageBody.text).toContain(
          "Caller: This is the bank. Transfer money now.",
        );
      },
    );
  });

  it("refuses a transcript callback from a chat that did not receive the alert", async () => {
    const botTokenFixture = ["123456", "telegram", "fixture"].join(":");
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ ok: true, result: { message_id: 103 } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    seedCaregiverAlertDelivery("conv_private", "112233");
    fake().liveCallEvents.set("evt-private", {
      id: "evt-private",
      session_id: "CA-private",
      conversation_id: "conv_private",
      event_type: "post_call_transcript",
      speaker: "caller",
      text: "Sensitive transcript text.",
      signals: [],
      risk_delta: 0,
      provider_event: null,
      provider_event_at: null,
      created_at: "2026-06-24T17:00:00.000Z",
    });

    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
        ELEVENLABS_API_KEY: "elevenlabs-fixture-key",
      },
      async () => {
        const response = await telegramWebhook(
          telegramCallbackRequest("tx:conv_private"),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          method: "answerCallbackQuery",
          callback_query_id: "callback-123",
          text: "Transcript is not available for this alert.",
          show_alert: true,
        });
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );
  });

  it("falls back to ElevenLabs when the stored transcript lookup fails", async () => {
    const botTokenFixture = ["123456", "telegram", "fixture"].join(":");
    const apiKeyFixture = ["elevenlabs", "fixture", "key"].join("-");
    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      const urlString = String(url);

      if (urlString.includes("/convai/conversations/conv_provider_fallback")) {
        return Response.json({
          conversation_id: "conv_provider_fallback",
          transcript: [
            { role: "agent", message: "Hello, who is this?" },
            { role: "user", message: "This is your bank." },
          ],
        });
      }

      if (urlString.startsWith(`https://api.telegram.org/bot${botTokenFixture}/sendMessage`)) {
        return Response.json({ ok: true, result: { message_id: 102 } });
      }

      throw new Error(`Unexpected fetch: ${urlString}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    seedCaregiverAlertDelivery("conv_provider_fallback");
    fake().readErrors.set("live_call_events", "stored transcript lookup failed");

    await withEnv(
      {
        TELEGRAM_WEBHOOK_SECRET: webhookTokenFixture,
        TELEGRAM_BOT_TOKEN: botTokenFixture,
        ELEVENLABS_API_KEY: apiKeyFixture,
      },
      async () => {
        const response = await telegramWebhook(
          telegramCallbackRequest("tx:conv_provider_fallback"),
        );
        const body = await readJson(response);
        const telegramCall = fetchMock.mock.calls.find(([url]) =>
          String(url).startsWith("https://api.telegram.org/"),
        );

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          method: "answerCallbackQuery",
          callback_query_id: "callback-123",
          text: "Transcript sent.",
        });
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
          "/convai/conversations/conv_provider_fallback",
        );
        expect(telegramCall).toBeDefined();
        const telegramBody = JSON.parse(String(telegramCall?.[1]?.body)) as {
          chat_id: string;
          text: string;
        };
        expect(telegramBody).toMatchObject({ chat_id: "42424242" });
        expect(telegramBody.text).toContain("Call: conv_provider_fallback");
        expect(telegramBody.text).toContain("Caller: This is your bank.");
      },
    );
  });

  it("sends caregiver alerts with inline action buttons and no token leakage", async () => {
    const botTokenFixture = ["123456", "telegram", "fixture"].join(":");
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        ok: true,
        result: {
          message_id: 99,
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendTelegramCaregiverAlert({
      botToken: botTokenFixture,
      chatId: "42424242",
      callId: "call_123",
      protectedNumber: "+16505550100",
      callerNumber: "+16505550101",
      decision: "BLOCK_AND_REPORT",
      riskLevel: "HIGH",
      summary:
        "Caller claimed to be from police and demanded PayNow transfer.",
      transcriptAvailable: true,
      dashboardUrl: "https://example.com/dashboard/call_123",
      fetchImpl: fetchMock,
    });
    const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      text: string;
      reply_markup: {
        inline_keyboard: Array<Array<{ text: string; callback_data?: string; url?: string }>>;
      };
    };
    const serialized = JSON.stringify({ result, requestBody });

    expect(result).toMatchObject({
      ok: true,
      messageId: 99,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      `https://api.telegram.org/bot${botTokenFixture}/sendMessage`,
    );
    expect(requestBody.text).toContain("Incoming call screened");
    expect(requestBody.text).toContain("+16 **** 0100");
    expect(requestBody.text).toContain("+16 **** 0101");
    expect(requestBody.reply_markup.inline_keyboard.flat()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: "Transcript", callback_data: "tx:call_123" }),
        expect.objectContaining({ text: "False Positive", callback_data: "fp:call_123" }),
        expect.objectContaining({ text: "Whitelist", callback_data: "wl:call_123" }),
        expect.objectContaining({ text: "Report + Block", callback_data: "rb:call_123" }),
        expect.objectContaining({ text: "Open Dashboard", url: "https://example.com/dashboard/call_123" }),
      ]),
    );
    expect(serialized).not.toContain(botTokenFixture);
  });
});
