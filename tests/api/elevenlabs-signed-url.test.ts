import { afterEach, describe, expect, it, vi } from "vitest";

import * as compatibilityRoute from "@/app/api/elevenlabs/signed-url/route";
import * as prdAliasRoute from "@/app/api/session/elevenlabs-signed-url/route";
import { readJson, withEnv } from "./test-helpers";

const elevenlabsKeyFixture = ["elevenlabs", "fixture"].join("-");
const monitorAccessTokenFixture = "monitor-token-fixture-32-characters-minimum";

describe("ElevenLabs signed-url routes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is POST-only and rejects unauthenticated paid URL issuance", async () => {
    await withEnv({ MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture }, async () => {
      const fetchMock = vi.fn<typeof fetch>();
      vi.stubGlobal("fetch", fetchMock);

      const response = await compatibilityRoute.POST(
        new Request("http://localhost/api/elevenlabs/signed-url", { method: "POST" }),
      );

      expect(compatibilityRoute).not.toHaveProperty("GET");
      expect(prdAliasRoute).not.toHaveProperty("GET");
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it("returns a scripted fallback to an authenticated owner when provider secrets are missing", async () => {
    await withEnv(
      {
        MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
        ELEVENLABS_API_KEY: undefined,
        ELEVENLABS_AGENT_ID: undefined,
      },
      async () => {
        const response = await compatibilityRoute.POST(authenticatedRequest());
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: false,
          error: { code: "ELEVENLABS_NOT_CONFIGURED" },
          data: { mode: "fallback", provider: "elevenlabs" },
        });
      },
    );
  });

  it("requests a signed URL with the API key kept server-side", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ signed_url: "wss://elevenlabs.example/signed" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await withEnv(
      {
        MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
        ELEVENLABS_API_KEY: elevenlabsKeyFixture,
        ELEVENLABS_AGENT_ID: "agent_test",
      },
      async () => {
        const response = await compatibilityRoute.POST(authenticatedRequest());
        const body = await readJson(response);
        const serialized = JSON.stringify(body);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: {
            mode: "voice",
            provider: "elevenlabs",
            signedUrl: "wss://elevenlabs.example/signed",
          },
        });
        expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
          headers: expect.objectContaining({ "xi-api-key": elevenlabsKeyFixture }),
        });
        expect(serialized).not.toContain(elevenlabsKeyFixture);
        expect(serialized).not.toContain("agent_test");
      },
    );
  });

  it("keeps the authenticated POST alias without leaking credentials", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ signedUrl: "wss://elevenlabs.example/prd-alias" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await withEnv(
      {
        MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
        ELEVENLABS_API_KEY: elevenlabsKeyFixture,
        ELEVENLABS_AGENT_ID: "agent_test",
      },
      async () => {
        const response = await prdAliasRoute.POST(authenticatedRequest());
        const body = await readJson(response);

        expect(response.status).toBe(200);
        expect(body).toMatchObject({
          success: true,
          data: { signedUrl: "wss://elevenlabs.example/prd-alias" },
        });
        expect(JSON.stringify(body)).not.toContain(elevenlabsKeyFixture);
      },
    );
  });
});

function authenticatedRequest() {
  return new Request("http://localhost/api/elevenlabs/signed-url", {
    method: "POST",
    headers: { authorization: `Bearer ${monitorAccessTokenFixture}` },
  });
}
