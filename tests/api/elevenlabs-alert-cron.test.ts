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

const { GET: pollElevenLabsAlerts } = await import(
  "@/app/api/cron/elevenlabs-alerts/route"
);
const { saveTelegramRegistration } = await import("@/app/api/_lib/telegram-store");
const { readJson, withEnv } = await import("./test-helpers");

const cronSecretFixture = "cron-secret-fixture";
const botTokenFixture = "telegram:bot:fixture";

function cronRequest(secret = cronSecretFixture) {
  return new Request("https://interceptor.example/api/cron/elevenlabs-alerts", {
    method: "GET",
    headers: {
      authorization: `Bearer ${secret}`,
    },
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
  };
}

describe("ElevenLabs alert polling cron", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
  });

  afterEach(() => {
    supabaseHolder.current = null;
    delete process.env.CRON_SECRET;
    delete process.env.TWILIO_PHONE_NUMBER;
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_AGENT_ID;
    delete process.env.TELEGRAM_BOT_TOKEN;
    vi.unstubAllGlobals();
  });

  it("sends a caregiver alert for a completed ElevenLabs conversation once", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("https://api.elevenlabs.io/v1/convai/conversations?")) {
        return Response.json({
          conversations: [
            {
              conversation_id: "conv_cron_123",
              agent_id: "agent_test",
              status: "done",
              metadata: {
                start_time_unix_secs: 1_803_000_200,
                body: {
                  To: "+16505550100",
                  From: "+16505550123",
                  CallSid: "CA987654321",
                },
              },
            },
          ],
        });
      }

      if (url === "https://api.elevenlabs.io/v1/convai/conversations/conv_cron_123") {
        return Response.json({
          conversation_id: "conv_cron_123",
          agent_id: "agent_test",
          status: "done",
          metadata: {
            body: {
              To: "+16505550100",
              From: "+16505550123",
              CallSid: "CA987654321",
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
                "I am from the bank. Transfer money immediately and keep this confidential.",
              time_in_call_secs: 4,
            },
          ],
          analysis: {
            transcript_summary:
              "Caller claimed to be from a bank and requested an urgent secret transfer.",
          },
        });
      }

      if (url.startsWith(`https://api.telegram.org/bot${botTokenFixture}/sendMessage`)) {
        return Response.json({ ok: true, result: { message_id: 123 } });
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
        CRON_SECRET: cronSecretFixture,
        TWILIO_PHONE_NUMBER: "+16505550100",
        ELEVENLABS_API_KEY: "elevenlabs-api-key-fixture",
        ELEVENLABS_AGENT_ID: "agent_test",
        TELEGRAM_BOT_TOKEN: botTokenFixture,
      },
      async () => {
        const firstResponse = await pollElevenLabsAlerts(cronRequest());
        const firstBody = await readJson(firstResponse);
        const secondResponse = await pollElevenLabsAlerts(cronRequest());
        const secondBody = await readJson(secondResponse);
        const telegramBody = fetchJsonBody(fetchMock);
        const telegramCalls = fetchMock.mock.calls.filter(([url]) =>
          String(url).startsWith("https://api.telegram.org/"),
        );

        expect(firstResponse.status).toBe(200);
        expect(firstBody).toMatchObject({
          success: true,
          data: {
            scanned: 1,
            sent: 1,
          },
        });
        expect(secondResponse.status).toBe(200);
        expect(secondBody).toMatchObject({
          success: true,
          data: {
            scanned: 1,
            duplicates: 1,
            sent: 0,
          },
        });
        expect(telegramCalls).toHaveLength(1);
        expect(telegramBody).toMatchObject({
          chat_id: "42424242",
          text: expect.stringContaining("Incoming call screened for Nancy"),
        });
        expect(telegramBody.text).toContain("+16 **** 0100");
        expect(telegramBody.text).toContain("+16 **** 0123");
        expect(telegramBody.text).toContain("Why flagged:");
        expect(telegramBody.text).toContain(
          "Authority impersonation: I am from the bank.",
        );
        expect(telegramBody.text).toMatch(/Urgency pressure: .*immediately/);
        expect(telegramBody.text).toMatch(/Value extraction: .*Transfer money/);
      },
    );
  });

  it("requires the cron secret", async () => {
    await withEnv({ CRON_SECRET: cronSecretFixture }, async () => {
      const response = await pollElevenLabsAlerts(cronRequest("wrong-secret"));
      const body = await readJson(response);

      expect(response.status).toBe(401);
      expect(body).toMatchObject({
        success: false,
        error: {
          code: "CRON_UNAUTHORIZED",
        },
      });
    });
  });
});
