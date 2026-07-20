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
}));

const { GET: purgeSensitiveData } = await import(
  "@/app/api/cron/purge-sensitive-data/route"
);
const { readJson, withEnv } = await import("./test-helpers");

const cronSecretFixture = "cron-secret-fixture";

describe("sensitive data retention cron", () => {
  beforeEach(() => {
    supabaseHolder.current = createFakeSupabaseClient();
    seedRows(supabaseHolder.current);
  });

  afterEach(() => {
    supabaseHolder.current = null;
  });

  it("deletes expired call data while preserving recent records", async () => {
    await withEnv(
      {
        CRON_SECRET: cronSecretFixture,
        SENSITIVE_DATA_RETENTION_DAYS: "30",
      },
      async () => {
        const response = await purgeSensitiveData(
          new Request("http://localhost/api/cron/purge-sensitive-data", {
            headers: { authorization: `Bearer ${cronSecretFixture}` },
          }),
        );
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: { retentionDays: 30 },
        });
        expect(supabaseHolder.current?.liveCallEvents.has("old-event")).toBe(false);
        expect(supabaseHolder.current?.liveCallEvents.has("recent-event")).toBe(true);
        expect(supabaseHolder.current?.activeCallSessions.has("old-session")).toBe(false);
        expect(supabaseHolder.current?.activeCallSessions.has("recent-session")).toBe(true);
        expect(
          supabaseHolder.current?.caregiverAlertDeliveries.has("old-delivery"),
        ).toBe(false);
      },
    );
  });

  it("rejects unauthenticated purge requests", async () => {
    await withEnv({ CRON_SECRET: cronSecretFixture }, async () => {
      const response = await purgeSensitiveData(
        new Request("http://localhost/api/cron/purge-sensitive-data"),
      );

      expect(response.status).toBe(401);
    });
  });
});

function seedRows(fake: FakeSupabase) {
  fake.liveCallEvents.set("old-event", {
    id: "old-event",
    created_at: "2026-05-01T00:00:00.000Z",
  });
  fake.liveCallEvents.set("recent-event", {
    id: "recent-event",
    created_at: "2026-07-20T00:00:00.000Z",
  });
  fake.activeCallSessions.set("old-session", {
    id: "old-session",
    updated_at: "2026-05-01T00:00:00.000Z",
  });
  fake.activeCallSessions.set("recent-session", {
    id: "recent-session",
    updated_at: "2026-07-20T00:00:00.000Z",
  });
  fake.caregiverAlertDeliveries.set("old-delivery", {
    conversation_id: "old-delivery",
    delivered_at: "2026-05-01T00:00:00.000Z",
  });
}
