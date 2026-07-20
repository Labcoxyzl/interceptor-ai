import { afterEach, describe, expect, it } from "vitest";

import { MONITOR_SESSION_COOKIE } from "@/app/api/_lib/monitor-auth";
import {
  DELETE,
  POST,
  resetMonitorLoginAttemptsForTests,
} from "@/app/api/monitor/session/route";
import { jsonRequest, readJson, withEnv } from "./test-helpers";

const monitorTokenFixture = "monitor-token-fixture-32-characters-minimum";

describe("monitor browser session", () => {
  afterEach(() => {
    resetMonitorLoginAttemptsForTests();
  });
  it("creates an HttpOnly strict cookie for the configured owner token", async () => {
    await withEnv({ MONITOR_ACCESS_TOKEN: monitorTokenFixture }, async () => {
      const response = await POST(
        jsonRequest("/api/monitor/session", { token: monitorTokenFixture }),
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toContain(`${MONITOR_SESSION_COOKIE}=`);
      expect(response.headers.get("set-cookie")).toContain("HttpOnly");
      expect(response.headers.get("set-cookie")).toContain("SameSite=strict");
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    });
  });

  it("rejects the wrong token without reflecting it", async () => {
    await withEnv({ MONITOR_ACCESS_TOKEN: monitorTokenFixture }, async () => {
      const response = await POST(
        jsonRequest("/api/monitor/session", { token: "wrong-token" }),
      );
      const serialized = JSON.stringify(await readJson(response));

      expect(response.status).toBe(401);
      expect(serialized).not.toContain("wrong-token");
      expect(serialized).not.toContain(monitorTokenFixture);
      expect(response.headers.get("set-cookie")).toBeNull();
    });
  });

  it("fails closed when the owner token is not configured", async () => {
    await withEnv({ MONITOR_ACCESS_TOKEN: undefined }, async () => {
      const response = await POST(
        jsonRequest("/api/monitor/session", { token: monitorTokenFixture }),
      );

      expect(response.status).toBe(503);
    });
  });

  it("clears the browser session cookie", async () => {
    const response = await DELETE();

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain(`${MONITOR_SESSION_COOKIE}=`);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("throttles repeated invalid login attempts", async () => {
    await withEnv({ MONITOR_ACCESS_TOKEN: monitorTokenFixture }, async () => {
      const responses: Response[] = [];

      for (let attempt = 0; attempt < 6; attempt += 1) {
        responses.push(
          await POST(
            jsonRequest(
              "/api/monitor/session",
              { token: "wrong-token" },
              { headers: { "x-vercel-forwarded-for": "203.0.113.10" } },
            ),
          ),
        );
      }

      expect(responses.slice(0, 5).map((response) => response.status)).toEqual([
        401, 401, 401, 401, 401,
      ]);
      expect(responses[5]?.status).toBe(429);
      expect(responses[5]?.headers.get("retry-after")).toBeTruthy();
    });
  });
});
