import { describe, expect, it } from "vitest";

import {
  MONITOR_SESSION_COOKIE,
  authorizeMonitorRequest,
  createMonitorSessionValue,
  verifyMonitorSessionValue,
} from "@/app/api/_lib/monitor-auth";

const monitorTokenFixture = "monitor-token-fixture-32-characters-minimum";

describe("monitor authentication", () => {
  it("accepts the configured bearer token for service workers", () => {
    const result = authorizeMonitorRequest(
      new Request("http://localhost/api/monitor/active-calls", {
        headers: { authorization: `Bearer ${monitorTokenFixture}` },
      }),
      { MONITOR_ACCESS_TOKEN: monitorTokenFixture },
    );

    expect(result).toMatchObject({ authorized: true, method: "bearer" });
  });

  it("accepts a signed, unexpired browser session cookie", () => {
    const now = Date.UTC(2026, 6, 21, 0, 0, 0);
    const value = createMonitorSessionValue(monitorTokenFixture, now);
    const result = authorizeMonitorRequest(
      new Request("http://localhost/api/monitor/active-calls", {
        headers: { cookie: `${MONITOR_SESSION_COOKIE}=${value}` },
      }),
      { MONITOR_ACCESS_TOKEN: monitorTokenFixture },
      now + 1_000,
    );

    expect(result).toMatchObject({ authorized: true, method: "cookie" });
    expect(verifyMonitorSessionValue(value, monitorTokenFixture, now + 1_000)).toBe(true);
  });

  it("rejects tampered and expired browser sessions", () => {
    const now = Date.UTC(2026, 6, 21, 0, 0, 0);
    const value = createMonitorSessionValue(monitorTokenFixture, now);
    const [payload, signature] = value.split(".");
    const tampered = `${payload}.${signature?.replace(/^./, signature[0] === "a" ? "b" : "a")}`;

    expect(verifyMonitorSessionValue(tampered, monitorTokenFixture, now)).toBe(false);
    expect(verifyMonitorSessionValue(value, monitorTokenFixture, now + 12 * 60 * 60 * 1_000 + 1)).toBe(false);
  });

  it("fails closed when the token is missing or too short", () => {
    const request = new Request("http://localhost/api/monitor/active-calls");

    expect(authorizeMonitorRequest(request, {})).toMatchObject({
      authorized: false,
      status: 503,
    });
    expect(
      authorizeMonitorRequest(request, { MONITOR_ACCESS_TOKEN: "too-short" }),
    ).toMatchObject({ authorized: false, status: 503 });
  });

  it("rejects invalid credentials without reflecting either token", () => {
    const result = authorizeMonitorRequest(
      new Request("http://localhost/api/monitor/active-calls", {
        headers: { authorization: "Bearer wrong-token" },
      }),
      { MONITOR_ACCESS_TOKEN: monitorTokenFixture },
    );

    expect(result).toMatchObject({ authorized: false, status: 401 });
    expect(JSON.stringify(result)).not.toContain(monitorTokenFixture);
    expect(JSON.stringify(result)).not.toContain("wrong-token");
  });
});
