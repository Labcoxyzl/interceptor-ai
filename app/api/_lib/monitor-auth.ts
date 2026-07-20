import {
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";

import { fail } from "@/app/api/_lib/responses";

export const MONITOR_SESSION_COOKIE = "interceptor_monitor_session";

const MINIMUM_TOKEN_LENGTH = 43;
const SESSION_TTL_MS = 12 * 60 * 60 * 1_000;

type MonitorEnvironment = Record<string, string | undefined>;

export type MonitorAuthorization =
  | { authorized: true; method: "bearer" | "cookie" }
  | {
      authorized: false;
      status: 401 | 503;
      code: "MONITOR_AUTH_REQUIRED" | "MONITOR_AUTH_NOT_CONFIGURED";
    };

export function readMonitorAccessToken(
  env: MonitorEnvironment = process.env,
): string | null {
  const token = env.MONITOR_ACCESS_TOKEN?.trim();

  return token &&
    token.length >= MINIMUM_TOKEN_LENGTH &&
    token.length <= 256 &&
    /^[A-Za-z0-9_-]+$/.test(token)
    ? token
    : null;
}

export function createMonitorSessionValue(
  token: string,
  now = Date.now(),
): string {
  const expiresAt = Math.trunc((now + SESSION_TTL_MS) / 1_000).toString();
  const signature = signSessionExpiry(expiresAt, token);

  return `${expiresAt}.${signature}`;
}

export function verifyMonitorSessionValue(
  value: string | undefined,
  token: string,
  now = Date.now(),
): boolean {
  if (!value || token.trim().length < MINIMUM_TOKEN_LENGTH) {
    return false;
  }

  const [expiresAt, receivedSignature, ...extraParts] = value.split(".");
  const expiresAtSeconds = Number(expiresAt);

  if (
    extraParts.length > 0 ||
    !expiresAt ||
    !receivedSignature ||
    !Number.isSafeInteger(expiresAtSeconds) ||
    expiresAtSeconds * 1_000 < now
  ) {
    return false;
  }

  return secureEqual(receivedSignature, signSessionExpiry(expiresAt, token));
}

export function authorizeMonitorRequest(
  request: Request,
  env: MonitorEnvironment = process.env,
  now = Date.now(),
): MonitorAuthorization {
  const token = readMonitorAccessToken(env);

  if (!token) {
    return {
      authorized: false,
      status: 503,
      code: "MONITOR_AUTH_NOT_CONFIGURED",
    };
  }

  const bearer = readBearerToken(request.headers.get("authorization"));

  if (bearer && secureEqual(bearer, token)) {
    return { authorized: true, method: "bearer" };
  }

  const cookie = readCookie(request.headers.get("cookie"), MONITOR_SESSION_COOKIE);

  if (verifyMonitorSessionValue(cookie, token, now)) {
    return { authorized: true, method: "cookie" };
  }

  return {
    authorized: false,
    status: 401,
    code: "MONITOR_AUTH_REQUIRED",
  };
}

export function verifyMonitorAccessToken(
  candidate: string,
  env: MonitorEnvironment = process.env,
) {
  const token = readMonitorAccessToken(env);

  return Boolean(token && secureEqual(candidate, token));
}

export function verifyMonitorBrowserSession(
  value: string | undefined,
  env: MonitorEnvironment = process.env,
  now = Date.now(),
) {
  const token = readMonitorAccessToken(env);

  return Boolean(token && verifyMonitorSessionValue(value, token, now));
}

export function requireMonitorAccess(request: Request): Response | null {
  const result = authorizeMonitorRequest(request);

  if (result.authorized) {
    return null;
  }

  const response = fail(
    result.code,
    result.status === 503
      ? "Monitor authentication is not configured."
      : "Monitor authentication is required.",
    result.status,
  );
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("vary", "cookie, authorization");

  return response;
}

export function privateMonitorResponse<T extends Response>(response: T) {
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("vary", "cookie, authorization");

  return response;
}

export function monitorSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict" as const,
    path: "/",
    maxAge: Math.trunc(SESSION_TTL_MS / 1_000),
  };
}

function signSessionExpiry(expiresAt: string, token: string) {
  return createHmac("sha256", token)
    .update(`interceptor-monitor:${expiresAt}`)
    .digest("base64url");
}

function secureEqual(received: string, expected: string) {
  const receivedDigest = createHash("sha256").update(received).digest();
  const expectedDigest = createHash("sha256").update(expected).digest();

  return timingSafeEqual(receivedDigest, expectedDigest);
}

function readBearerToken(header: string | null) {
  if (!header) {
    return null;
  }

  const match = /^Bearer\s+([^\s]+)$/i.exec(header.trim());

  return match?.[1] ?? null;
}

function readCookie(header: string | null, name: string) {
  if (!header) {
    return undefined;
  }

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");

    if (separator < 0 || part.slice(0, separator).trim() !== name) {
      continue;
    }

    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }

  return undefined;
}
