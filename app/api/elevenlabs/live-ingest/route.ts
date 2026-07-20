import { timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { ingestElevenLabsLiveMonitorEvent } from "@/app/api/_lib/live-monitor-ingest";
import {
  fail,
  ok,
  readJsonBody,
  validationFailure,
} from "@/app/api/_lib/responses";

export const runtime = "nodejs";

const liveIngestSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(160).optional(),
    callSid: z.string().trim().min(6).max(120).optional(),
    conversationId: z.string().trim().min(1).max(160).optional(),
    agentId: z.string().trim().min(1).max(160).optional(),
    protectedNumber: z.string().trim().min(3).max(64).optional(),
    callerNumber: z.string().trim().min(3).max(64).optional(),
    event: z.unknown().refine((value) => value !== undefined, {
      message: "Provider event is required.",
    }),
  })
  .strict()
  .refine((value) => value.sessionId || value.callSid || value.conversationId, {
    message: "At least one session identifier is required.",
    path: ["sessionId"],
  });

export async function POST(request: Request) {
  const auth = authenticateLiveIngest(request.headers);

  if (!auth.valid) {
    return fail(
      auth.code,
      "ElevenLabs live ingest authentication failed.",
      auth.code === "ELEVENLABS_LIVE_INGEST_SECRET_NOT_CONFIGURED" ? 503 : 401,
    );
  }

  try {
    const body = liveIngestSchema.parse(await readJsonBody(request));
    const result = await ingestElevenLabsLiveMonitorEvent({
      sessionId: body.sessionId,
      callSid: body.callSid,
      conversationId: body.conversationId,
      agentId: body.agentId,
      protectedNumber: body.protectedNumber,
      callerNumber: body.callerNumber,
      event: body.event,
    });

    return ok(result);
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.startsWith("Failed to upsert") ||
        error.message.startsWith("Failed to append") ||
        error.message.startsWith("Failed to list") ||
        error.message.startsWith("Failed to read"))
    ) {
      return fail(
        "LIVE_MONITOR_STORE_ERROR",
        "Live monitor event could not be recorded.",
        500,
      );
    }

    return validationFailure(error);
  }
}

function authenticateLiveIngest(headers: Headers):
  | { valid: true; code?: never }
  | {
      valid: false;
      code:
        | "ELEVENLABS_LIVE_INGEST_SECRET_NOT_CONFIGURED"
        | "ELEVENLABS_LIVE_INGEST_UNAUTHORIZED";
    } {
  const configuredSecret = process.env.ELEVENLABS_LIVE_INGEST_SECRET?.trim();

  if (!configuredSecret) {
    return {
      valid: false,
      code: "ELEVENLABS_LIVE_INGEST_SECRET_NOT_CONFIGURED",
    };
  }

  const receivedSecret =
    headers.get("x-interceptor-webhook-secret")?.trim() ??
    readBearerToken(headers.get("authorization"));

  if (!receivedSecret || !safeEqual(receivedSecret, configuredSecret)) {
    return { valid: false, code: "ELEVENLABS_LIVE_INGEST_UNAUTHORIZED" };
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
