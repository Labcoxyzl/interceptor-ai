import { createHmac, timingSafeEqual } from "crypto";
import { z } from "zod";

import { redactSensitiveText } from "@/app/api/_lib/redaction";

type TwilioValidationInput = {
  authToken?: string;
  signature?: string;
  url: string;
  params: URLSearchParams;
};

type TwilioWebhookEnv = {
  [key: string]: string | undefined;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_PHONE_NUMBER?: string;
};

const twilioVoiceWebhookSchema = z.object({
  CallSid: z.string().trim().min(1).max(80),
  From: z.string().trim().min(1).max(80),
  To: z.string().trim().min(1).max(80),
  CallStatus: z.string().trim().min(1).max(80),
  SpeechResult: z.string().trim().max(12_000).optional(),
});

const twilioStatusWebhookSchema = z.object({
  CallSid: z.string().trim().min(1).max(80),
  From: z.string().trim().min(1).max(80),
  To: z.string().trim().min(1).max(80),
  CallStatus: z.string().trim().min(1).max(80),
  CallDuration: z.coerce.number().int().min(0).max(24 * 60 * 60).optional(),
});

export function validateTwilioWebhookSignature(input: TwilioValidationInput) {
  const authToken = input.authToken?.trim();
  const signature = input.signature?.trim();

  if (!authToken || !signature) {
    return {
      valid: false,
      reason: "TWILIO_SIGNATURE_NOT_CONFIGURED" as const,
    };
  }

  const expected = createHmac("sha1", authToken)
    .update(buildTwilioSignatureBase(input.url, input.params))
    .digest("base64");
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(signature);

  if (expectedBuffer.length !== receivedBuffer.length) {
    return {
      valid: false,
      reason: "TWILIO_SIGNATURE_MISMATCH" as const,
    };
  }

  return {
    valid: timingSafeEqual(expectedBuffer, receivedBuffer),
    reason: timingSafeEqual(expectedBuffer, receivedBuffer)
      ? undefined
      : ("TWILIO_SIGNATURE_MISMATCH" as const),
  };
}

export function readTwilioWebhookConfig(
  env: TwilioWebhookEnv = process.env,
) {
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const phoneNumber = env.TWILIO_PHONE_NUMBER?.trim();

  if (!authToken || !phoneNumber) {
    return {
      configured: false as const,
      reason: "TWILIO_WEBHOOK_NOT_CONFIGURED" as const,
      transferStatus: "experimental_stub_not_integrated" as const,
    };
  }

  return {
    configured: true as const,
    phoneNumber,
    transferStatus: "experimental_stub_not_integrated" as const,
  };
}

export function createExperimentalTwilioTransferStub(input: {
  callSid: string;
  toNumber: string;
  env?: TwilioWebhookEnv;
}) {
  const config = readTwilioWebhookConfig(input.env);

  return {
    provider: "twilio" as const,
    callSid: input.callSid,
    status: "experimental_stub_not_integrated" as const,
    transfer: {
      enabled: false,
      experimental: true,
      toNumber: input.toNumber,
      reason:
        "V2 transfer-to-parent is an experimental stub until real Twilio transfer integration is verified.",
    },
    config,
  };
}

export function parseTwilioVoiceWebhook(params: URLSearchParams) {
  const raw = Object.fromEntries(params.entries());
  const parsed = twilioVoiceWebhookSchema.parse(raw);

  return {
    provider: "twilio" as const,
    callSid: parsed.CallSid,
    from: parsed.From,
    to: parsed.To,
    callStatus: parsed.CallStatus,
    transcript: parsed.SpeechResult
      ? redactSensitiveText(parsed.SpeechResult)
      : undefined,
  };
}

export function parseTwilioStatusWebhook(params: URLSearchParams) {
  const raw = Object.fromEntries(params.entries());
  const parsed = twilioStatusWebhookSchema.parse(raw);

  return {
    provider: "twilio" as const,
    callSid: parsed.CallSid,
    from: parsed.From,
    to: parsed.To,
    callStatus: parsed.CallStatus.toLowerCase(),
    callDurationSeconds: parsed.CallDuration,
  };
}

function buildTwilioSignatureBase(url: string, params: URLSearchParams) {
  const sorted = [...params.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );

  return sorted.reduce(
    (base, [key, value]) => `${base}${key}${value}`,
    url,
  );
}
