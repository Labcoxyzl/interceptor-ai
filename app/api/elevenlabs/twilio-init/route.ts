import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { z } from "zod";

import { upsertTwilioInitSession } from "@/app/api/_lib/live-monitor-store";
import {
  fail,
  RequestValidationError,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

const twilioInitSchema = z
  .object({
    caller_id: z.string().trim().min(3).max(64),
    agent_id: z.string().trim().min(1).max(160),
    called_number: z.string().trim().min(3).max(64),
    call_sid: z.string().trim().min(6).max(120),
  })
  .strict();

export async function POST(request: Request) {
  const auth = authenticateTwilioInit(request.headers);

  if (!auth.valid) {
    return fail(
      auth.code,
      "ElevenLabs Twilio init authentication failed.",
      auth.code === "TWILIO_INIT_SECRET_NOT_CONFIGURED" ? 503 : 401,
    );
  }

  try {
    const body = twilioInitSchema.parse(await readTwilioInitPayload(request));
    const session = await upsertTwilioInitSession({
      callerId: body.caller_id,
      agentId: body.agent_id,
      calledNumber: body.called_number,
      callSid: body.call_sid,
    });
    const dynamicVariables = {
      session_id: session.id,
      call_sid: body.call_sid,
      caller_id: body.caller_id,
      called_number: body.called_number,
      agent_id: body.agent_id,
      monitoring_status: session.monitoringStatus,
    };

    return NextResponse.json({
      type: "conversation_initiation_client_data",
      dynamic_variables: dynamicVariables,
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Failed to upsert")) {
      return fail(
        "LIVE_MONITOR_STORE_ERROR",
        "Active call session could not be recorded.",
        500,
      );
    }

    return validationFailure(error);
  }
}

function authenticateTwilioInit(headers: Headers):
  | { valid: true; code?: never }
  | { valid: false; code: "TWILIO_INIT_SECRET_NOT_CONFIGURED" | "TWILIO_INIT_UNAUTHORIZED" } {
  const configuredSecret = process.env.ELEVENLABS_TWILIO_INIT_SECRET?.trim();

  if (!configuredSecret) {
    return { valid: false, code: "TWILIO_INIT_SECRET_NOT_CONFIGURED" };
  }

  const receivedSecret =
    headers.get("x-interceptor-webhook-secret")?.trim() ??
    readBearerToken(headers.get("authorization"));

  if (!receivedSecret || !safeEqual(receivedSecret, configuredSecret)) {
    return { valid: false, code: "TWILIO_INIT_UNAUTHORIZED" };
  }

  return { valid: true };
}

function readBearerToken(authorization: string | null) {
  const match = authorization?.match(/^Bearer\s+(.+)$/i);

  return match?.[1]?.trim();
}

async function readTwilioInitPayload(request: Request) {
  const sources: Record<string, unknown>[] = [];
  const query = recordFromSearchParams(new URL(request.url).searchParams);

  if (Object.keys(query).length > 0) {
    sources.push(query);
  }

  const rawBody = await request.text();
  const body = parseRequestBody(rawBody, request.headers.get("content-type"));

  if (body) {
    sources.push(body);
  }

  const normalized = normalizeTwilioInitSources(sources);

  if (!normalized) {
    throw new RequestValidationError(
      "Twilio init request must include caller_id, agent_id, called_number, and call_sid.",
    );
  }

  return normalized;
}

function parseRequestBody(
  rawBody: string,
  contentType: string | null,
): Record<string, unknown> | null {
  const trimmed = rawBody.trim();

  if (!trimmed) {
    return null;
  }

  const normalizedContentType = contentType?.toLowerCase() ?? "";

  if (
    normalizedContentType.includes("application/json") ||
    trimmed.startsWith("{")
  ) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;

      if (!isRecord(parsed)) {
        throw new RequestValidationError("Twilio init JSON body must be an object.");
      }

      return parsed;
    } catch (error) {
      if (error instanceof RequestValidationError) {
        throw error;
      }

      throw new RequestValidationError("Twilio init request body must be valid JSON.");
    }
  }

  if (
    normalizedContentType.includes("application/x-www-form-urlencoded") ||
    trimmed.includes("=")
  ) {
    return recordFromSearchParams(new URLSearchParams(trimmed));
  }

  throw new RequestValidationError(
    "Twilio init request body must be JSON or form-encoded parameters.",
  );
}

function normalizeTwilioInitSources(sources: Record<string, unknown>[]) {
  const callerId = readAliasedString(sources, [
    "caller_id",
    "callerId",
    "from_number",
    "fromNumber",
    "from",
    "From",
    "system__caller_id",
  ]);
  const agentId =
    readAliasedString(sources, [
      "agent_id",
      "agentId",
      "system__agent_id",
    ]) ?? process.env.ELEVENLABS_AGENT_ID?.trim();
  const calledNumber =
    readAliasedString(sources, [
      "called_number",
      "calledNumber",
      "to_number",
      "toNumber",
      "to",
      "To",
      "system__called_number",
    ]) ?? process.env.TWILIO_PHONE_NUMBER?.trim();
  const callSid = readAliasedString(sources, [
    "call_sid",
    "callSid",
    "CallSid",
    "system__call_sid",
  ]);

  if (!callerId || !agentId || !calledNumber || !callSid) {
    return null;
  }

  return {
    caller_id: callerId,
    agent_id: agentId,
    called_number: calledNumber,
    call_sid: callSid,
  };
}

function readAliasedString(
  sources: Record<string, unknown>[],
  aliases: string[],
): string | null {
  for (const source of sources) {
    const value = findAliasedValue(source, aliases);

    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }

    if (typeof value === "number") {
      return String(value);
    }
  }

  return null;
}

function findAliasedValue(value: unknown, aliases: string[]): unknown {
  const normalizedAliases = new Set(aliases.map(normalizeAliasKey));

  return findNormalizedAliasedValue(value, normalizedAliases);
}

function findNormalizedAliasedValue(
  value: unknown,
  normalizedAliases: Set<string>,
): unknown {
  if (Array.isArray(value)) {
    for (const nested of value) {
      const found = findNormalizedAliasedValue(nested, normalizedAliases);

      if (found !== null && found !== undefined) {
        return found;
      }
    }

    return null;
  }

  if (!isRecord(value)) {
    return null;
  }

  for (const [key, nestedValue] of Object.entries(value)) {
    if (normalizedAliases.has(normalizeAliasKey(key))) {
      return nestedValue;
    }
  }

  for (const nested of Object.values(value)) {
    const found = findNormalizedAliasedValue(nested, normalizedAliases);

    if (found !== null && found !== undefined) {
      return found;
    }
  }

  return null;
}

function normalizeAliasKey(key: string) {
  return key.replace(/[\s-]+/g, "_").toLowerCase();
}

function recordFromSearchParams(params: URLSearchParams) {
  return Object.fromEntries(params.entries());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}
