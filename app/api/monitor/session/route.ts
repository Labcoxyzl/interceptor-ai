import { z } from "zod";

import {
  MONITOR_SESSION_COOKIE,
  createMonitorSessionValue,
  monitorSessionCookieOptions,
  readMonitorAccessToken,
  verifyMonitorAccessToken,
} from "@/app/api/_lib/monitor-auth";
import {
  RequestValidationError,
  fail,
  ok,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

const MAXIMUM_LOGIN_BODY_BYTES = 4_096;
const MAXIMUM_LOGIN_ATTEMPTS = 5;
const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1_000;
const loginSchema = z.object({
  token: z.string().min(1).max(1_024),
});
type LoginAttempt = { count: number; resetAt: number };
let loginAttemptsByClient = new Map<string, LoginAttempt>();

export async function POST(request: Request) {
  const configuredToken = readMonitorAccessToken();

  if (!configuredToken) {
    return privateResponse(
      fail(
        "MONITOR_AUTH_NOT_CONFIGURED",
        "Monitor authentication is not configured.",
        503,
      ),
    );
  }

  try {
    const input = loginSchema.parse(await readBoundedJson(request));
    const clientKey = monitorLoginClientKey(request);
    const attempt = consumeLoginAttempt(clientKey);

    if (!attempt.allowed) {
      const response = privateResponse(
        fail(
          "MONITOR_AUTH_RATE_LIMITED",
          "Too many monitor login attempts. Try again later.",
          429,
        ),
      );
      response.headers.set("retry-after", String(attempt.retryAfterSeconds));

      return response;
    }

    if (!verifyMonitorAccessToken(input.token)) {
      return privateResponse(
        fail("MONITOR_AUTH_INVALID", "Monitor access token is invalid.", 401),
      );
    }

    clearLoginAttempts(clientKey);
    const response = privateResponse(ok({ authenticated: true }));
    response.cookies.set(
      MONITOR_SESSION_COOKIE,
      createMonitorSessionValue(configuredToken),
      monitorSessionCookieOptions(),
    );

    return response;
  } catch (error) {
    return privateResponse(validationFailure(error));
  }
}

export function resetMonitorLoginAttemptsForTests() {
  loginAttemptsByClient = new Map();
}

export async function DELETE() {
  const response = privateResponse(ok({ authenticated: false }));
  response.cookies.set(MONITOR_SESSION_COOKIE, "", {
    ...monitorSessionCookieOptions(),
    maxAge: 0,
  });

  return response;
}

async function readBoundedJson(request: Request) {
  const contentLength = Number(request.headers.get("content-length"));

  if (Number.isFinite(contentLength) && contentLength > MAXIMUM_LOGIN_BODY_BYTES) {
    throw new RequestValidationError("Request body is too large.");
  }

  const body = await request.text();

  if (new TextEncoder().encode(body).byteLength > MAXIMUM_LOGIN_BODY_BYTES) {
    throw new RequestValidationError("Request body is too large.");
  }

  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw new RequestValidationError("Request body must be valid JSON.");
  }
}

function privateResponse<T extends Response>(response: T) {
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("vary", "cookie, authorization");

  return response;
}

function monitorLoginClientKey(request: Request) {
  const forwarded =
    request.headers.get("x-vercel-forwarded-for") ??
    request.headers.get("x-forwarded-for") ??
    "unknown";

  return forwarded.split(",")[0]?.trim().slice(0, 128) || "unknown";
}

function consumeLoginAttempt(clientKey: string, now = Date.now()) {
  const current = loginAttemptsByClient.get(clientKey);

  if (current && current.resetAt > now && current.count >= MAXIMUM_LOGIN_ATTEMPTS) {
    return {
      allowed: false as const,
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAt - now) / 1_000)),
    };
  }

  const nextAttempt =
    current && current.resetAt > now
      ? { count: current.count + 1, resetAt: current.resetAt }
      : { count: 1, resetAt: now + LOGIN_ATTEMPT_WINDOW_MS };
  loginAttemptsByClient = new Map(loginAttemptsByClient).set(
    clientKey,
    nextAttempt,
  );

  return { allowed: true as const, retryAfterSeconds: 0 };
}

function clearLoginAttempts(clientKey: string) {
  const nextAttempts = new Map(loginAttemptsByClient);
  nextAttempts.delete(clientKey);
  loginAttemptsByClient = nextAttempts;
}
