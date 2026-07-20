import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";
import { z } from "zod";

import {
  getCachedSupervisorToolResult,
  type CachedSupervisorToolInput,
} from "@/app/api/_lib/supervisor-tool";
import {
  fail,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

const supervisorToolSchema = z.object({}).passthrough();

export async function POST(request: Request) {
  const auth = authenticateSupervisorTool(request.headers);

  if (!auth.valid) {
    return fail(
      auth.code,
      "ElevenLabs supervisor tool authentication failed.",
      auth.code === "ELEVENLABS_SUPERVISOR_TOOL_SECRET_NOT_CONFIGURED"
        ? 503
        : 401,
    );
  }

  try {
    const body = supervisorToolSchema.parse(await readJsonBody(request));
    const result = await getCachedSupervisorToolResult(
      readSupervisorIdentifiers(body),
    );

    return NextResponse.json({
      success: true,
      data: result,
      result,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith("Failed to list") ||
        error.message.startsWith("Failed to read"))
    ) {
      return fail(
        "SUPERVISOR_TOOL_STORE_ERROR",
        "Cached supervisor state could not be read.",
        500,
      );
    }

    return validationFailure(error);
  }
}

function readSupervisorIdentifiers(
  body: Record<string, unknown>,
): CachedSupervisorToolInput {
  const records = candidateRecords(body);

  return {
    sessionId: firstString(records, [
      "sessionId",
      "session_id",
      "monitorSessionId",
      "monitor_session_id",
    ]),
    callSid: firstString(records, [
      "callSid",
      "call_sid",
      "twilioCallSid",
      "twilio_call_sid",
      "system__call_sid",
    ]),
    conversationId: firstString(records, [
      "conversationId",
      "conversation_id",
      "system__conversation_id",
    ]),
  };
}

function candidateRecords(root: Record<string, unknown>) {
  return [
    root,
    asRecord(root.parameters),
    asRecord(root.dynamic_variables),
    asRecord(root.dynamicVariables),
    asRecord(root.variables),
    asRecord(root.data),
    asRecord(root.payload),
    asRecord(asRecord(root.conversation_initiation_client_data)?.dynamic_variables),
  ].filter((record): record is Record<string, unknown> => Boolean(record));
}

function firstString(records: Record<string, unknown>[], keys: string[]) {
  for (const record of records) {
    for (const key of keys) {
      const value = record[key];

      if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
  }

  return null;
}

function authenticateSupervisorTool(headers: Headers):
  | { valid: true; code?: never }
  | {
      valid: false;
      code:
        | "ELEVENLABS_SUPERVISOR_TOOL_SECRET_NOT_CONFIGURED"
        | "ELEVENLABS_SUPERVISOR_TOOL_UNAUTHORIZED";
    } {
  const configuredSecret =
    process.env.ELEVENLABS_SUPERVISOR_TOOL_SECRET?.trim() ||
    process.env.ELEVENLABS_LIVE_INGEST_SECRET?.trim();

  if (!configuredSecret) {
    return {
      valid: false,
      code: "ELEVENLABS_SUPERVISOR_TOOL_SECRET_NOT_CONFIGURED",
    };
  }

  const receivedSecret =
    headers.get("x-interceptor-webhook-secret")?.trim() ??
    readBearerToken(headers.get("authorization"));

  if (!receivedSecret || !safeEqual(receivedSecret, configuredSecret)) {
    return { valid: false, code: "ELEVENLABS_SUPERVISOR_TOOL_UNAUTHORIZED" };
  }

  return { valid: true };
}

function readBearerToken(authorization: string | null) {
  const match = authorization?.match(/^Bearer\s+(.+)$/i);

  return match?.[1]?.trim();
}

function safeEqual(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
