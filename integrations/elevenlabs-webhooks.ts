import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { normalizeProtectedNumber } from "@/integrations/telegram";

const signatureToleranceSeconds = 5 * 60;

export const elevenLabsWebhookEventSchema = z
  .object({
    type: z.string().trim().min(1).max(120),
    event_timestamp: z.number().int().optional(),
    data: z
      .object({
        agent_id: z.string().trim().min(1).max(160).optional(),
        agent_name: z.string().trim().min(1).max(160).optional(),
        conversation_id: z.string().trim().min(1).max(160).optional(),
        status: z.string().trim().max(80).optional(),
        transcript: z.array(z.record(z.string(), z.unknown())).max(200).optional(),
        metadata: z.record(z.string(), z.unknown()).optional(),
        analysis: z.record(z.string(), z.unknown()).optional(),
        conversation_initiation_client_data: z
          .record(z.string(), z.unknown())
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

export type ElevenLabsWebhookEvent = z.infer<typeof elevenLabsWebhookEventSchema>;

export type ElevenLabsCallDetails = {
  callId: string;
  callSid: string | null;
  protectedNumber: string | null;
  callerNumber: string | null;
  transcript: Array<{
    speaker: "caller" | "agent" | "system";
    text: string;
    at?: string;
  }>;
  summary: string | null;
};

type SignatureResult =
  | { valid: true; reason?: undefined }
  | {
      valid: false;
      reason:
        | "ELEVENLABS_WEBHOOK_SECRET_NOT_CONFIGURED"
        | "ELEVENLABS_SIGNATURE_MISSING"
        | "ELEVENLABS_SIGNATURE_MALFORMED"
        | "ELEVENLABS_SIGNATURE_STALE"
        | "ELEVENLABS_SIGNATURE_MISMATCH";
    };

export function verifyElevenLabsWebhookSignature(
  headers: Headers,
  rawBody: string,
  env: NodeJS.ProcessEnv = process.env,
  now = new Date(),
): SignatureResult {
  const secret = env.ELEVENLABS_WEBHOOK_SECRET?.trim();

  if (!secret) {
    return { valid: false, reason: "ELEVENLABS_WEBHOOK_SECRET_NOT_CONFIGURED" };
  }

  const signatureHeader = headers.get("elevenlabs-signature")?.trim();

  if (!signatureHeader) {
    return { valid: false, reason: "ELEVENLABS_SIGNATURE_MISSING" };
  }

  const parts = parseSignatureHeader(signatureHeader);
  const timestamp = Number(parts.get("t"));
  const receivedSignature = parts.get("v0");

  if (!Number.isSafeInteger(timestamp) || !receivedSignature) {
    return { valid: false, reason: "ELEVENLABS_SIGNATURE_MALFORMED" };
  }

  const ageSeconds = Math.abs(Math.floor(now.getTime() / 1000) - timestamp);

  if (ageSeconds > signatureToleranceSeconds) {
    return { valid: false, reason: "ELEVENLABS_SIGNATURE_STALE" };
  }

  const signedPayload = `${timestamp}.${rawBody}`;
  const expectedHex = createHmac("sha256", secret).update(signedPayload).digest("hex");
  const expectedBase64 = createHmac("sha256", secret)
    .update(signedPayload)
    .digest("base64");

  if (
    !timingSafeStringEqual(receivedSignature, expectedHex) &&
    !timingSafeStringEqual(receivedSignature, expectedBase64)
  ) {
    return { valid: false, reason: "ELEVENLABS_SIGNATURE_MISMATCH" };
  }

  return { valid: true };
}

export function extractElevenLabsCallDetails(
  event: ElevenLabsWebhookEvent,
  options: { fallbackProtectedNumber?: string } = {},
): ElevenLabsCallDetails {
  const callId =
    getString(event.data, "conversation_id") ??
    getString(event.data, "call_id") ??
    `elevenlabs-${event.event_timestamp ?? Date.now()}`;
  const protectedNumber =
    firstNormalizedPhone(
      collectPhoneCandidates(event.data, protectedNumberKeys),
      options.fallbackProtectedNumber,
    ) ?? null;
  const callerNumber =
    firstNormalizedPhone(collectPhoneCandidates(event.data, callerNumberKeys)) ?? null;

  return {
    callId,
    callSid: firstStringCandidate(collectPhoneCandidates(event.data, callSidKeys)) ?? null,
    protectedNumber,
    callerNumber,
    transcript: extractTranscript(event.data),
    summary: extractSummary(event.data),
  };
}

function parseSignatureHeader(header: string) {
  return new Map(
    header
      .split(",")
      .map((part) => part.trim().split("=", 2))
      .filter((part): part is [string, string] => Boolean(part[0] && part[1])),
  );
}

function timingSafeStringEqual(received: string, expected: string) {
  const receivedBuffer = Buffer.from(received);
  const expectedBuffer = Buffer.from(expected);

  if (receivedBuffer.length !== expectedBuffer.length) {
    return false;
  }

  return timingSafeEqual(receivedBuffer, expectedBuffer);
}

const protectedNumberKeys = new Set([
  "to",
  "called",
  "called_number",
  "callednumber",
  "to_number",
  "tonumber",
  "protected_number",
  "protectednumber",
  "twilio_number",
  "twilionumber",
  "system__called_number",
]);

const callerNumberKeys = new Set([
  "from",
  "caller",
  "caller_number",
  "callernumber",
  "from_number",
  "fromnumber",
  "system__caller_id",
]);

const callSidKeys = new Set(["call_sid", "callsid", "system__call_sid"]);

function collectPhoneCandidates(value: unknown, keys: Set<string>, depth = 0): string[] {
  if (depth > 6 || !isRecord(value)) {
    return [];
  }

  return Object.entries(value).flatMap(([key, nestedValue]) => {
    const normalizedKey = key.replace(/[\s-]/g, "_").toLowerCase();
    const directCandidate =
      keys.has(normalizedKey) && typeof nestedValue === "string" ? [nestedValue] : [];

    if (isRecord(nestedValue)) {
      return [
        ...directCandidate,
        ...collectPhoneCandidates(nestedValue, keys, depth + 1),
      ];
    }

    if (Array.isArray(nestedValue)) {
      return [
        ...directCandidate,
        ...nestedValue.flatMap((item) => collectPhoneCandidates(item, keys, depth + 1)),
      ];
    }

    return directCandidate;
  });
}

function firstNormalizedPhone(candidates: string[], fallback?: string) {
  return [...candidates, fallback]
    .filter((candidate): candidate is string => typeof candidate === "string")
    .map((candidate) => normalizePhoneCandidate(candidate))
    .find((candidate): candidate is string => Boolean(candidate));
}

function firstStringCandidate(candidates: string[]) {
  return candidates.find((candidate) => candidate.trim())?.trim();
}

function normalizePhoneCandidate(candidate: string) {
  return normalizeProtectedNumber(candidate.trim().replace(/^tel:/i, ""));
}

function extractTranscript(data: ElevenLabsWebhookEvent["data"]) {
  return (data.transcript ?? [])
    .flatMap((turn) => {
      const text =
        getString(turn, "message") ??
        getString(turn, "text") ??
        getString(turn, "transcript");

      if (!text) {
        return [];
      }

      const role = (
        getString(turn, "role") ??
        getString(turn, "speaker") ??
        getString(turn, "source") ??
        ""
      ).toLowerCase();
      const timeInCallSecs = getNumber(turn, "time_in_call_secs");

      return [
        {
          speaker: roleToSpeaker(role),
          text: text.slice(0, 4_000),
          at: timeInCallSecs === undefined ? undefined : `${timeInCallSecs}s`,
        },
      ];
    })
    .slice(0, 80);
}

function roleToSpeaker(role: string): "caller" | "agent" | "system" {
  if (["user", "human", "caller", "customer"].some((candidate) => role.includes(candidate))) {
    return "caller";
  }

  if (["agent", "assistant", "ai"].some((candidate) => role.includes(candidate))) {
    return "agent";
  }

  return "system";
}

function extractSummary(data: ElevenLabsWebhookEvent["data"]) {
  const analysis = data.analysis;

  if (isRecord(analysis)) {
    const summary =
      getString(analysis, "transcript_summary") ??
      getString(analysis, "call_summary") ??
      getString(analysis, "summary");

    if (summary) {
      return summary.slice(0, 1_000);
    }
  }

  const directSummary = getString(data, "summary");

  return directSummary ? directSummary.slice(0, 1_000) : null;
}

function getString(record: Record<string, unknown>, key: string) {
  const value = record[key];

  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function getNumber(record: Record<string, unknown>, key: string) {
  const value = record[key];

  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
