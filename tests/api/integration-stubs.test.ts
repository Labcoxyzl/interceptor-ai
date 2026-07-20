import { describe, expect, it } from "vitest";
import { createHmac } from "crypto";

import { createScamReportPackage } from "@/app/api/_lib/report-package";
import {
  classifyRiskWithOpenAI,
  getOpenAIRiskClassifierStatus,
} from "@/integrations/openai-risk-classifier";
import { requestElevenLabsSignedUrl } from "@/integrations/elevenlabs";
import {
  createExperimentalTwilioTransferStub,
  parseTwilioVoiceWebhook,
  readTwilioWebhookConfig,
  validateTwilioWebhookSignature,
} from "@/integrations/twilio-webhooks";

describe("integration stubs", () => {
  it("keeps the OpenAI classifier in fallback when the API key is absent", () => {
    const status = getOpenAIRiskClassifierStatus({
      OPENAI_API_KEY: undefined,
      OPENAI_RISK_CLASSIFIER_MODEL: undefined,
      INTERCEPTOR_ENABLE_OPENAI_CLASSIFIER: undefined,
    });

    expect(status).toMatchObject({
      enabled: false,
      fallback: true,
      reason: "OPENAI_CLASSIFIER_NOT_CONFIGURED",
    });
  });

  it("enables optional OpenAI classifier enrichment when the API key exists", () => {
    const status = getOpenAIRiskClassifierStatus({
      OPENAI_API_KEY: "test-openai-key",
      INTERCEPTOR_ENABLE_OPENAI_CLASSIFIER: undefined,
    });

    expect(status).toMatchObject({
      enabled: true,
      fallback: false,
      model: expect.any(String),
    });
  });

  it("uses deterministic fallback when the OpenAI API key is missing", async () => {
    const result = await classifyRiskWithOpenAI({
      transcript: "caller transcript",
      env: {
        OPENAI_API_KEY: undefined,
      },
    });

    expect(result).toMatchObject({
      used: false,
      fallback: true,
      reason: "OPENAI_CLASSIFIER_NOT_CONFIGURED",
    });
  });

  it("validates successful OpenAI classifier JSON without exposing credentials", async () => {
    const fetchMock = async () =>
      Response.json({
        output_text: JSON.stringify({
          summary: "Caller claimed to be from a bank.",
          claimedIdentity: "Bank fraud department",
          evidenceSnippets: ["Caller requested transfer."],
        }),
      });

    const result = await classifyRiskWithOpenAI({
      transcript: "caller transcript",
      fetchImpl: fetchMock,
      env: {
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_RISK_CLASSIFIER_MODEL: "test-model",
      },
    });

    expect(result).toMatchObject({
      used: true,
      fallback: false,
      data: {
        claimedIdentity: "Bank fraud department",
      },
    });
    expect(JSON.stringify(result)).not.toContain("test-openai-key");
  });

  it("falls back when OpenAI returns an invalid or failed response", async () => {
    const invalid = await classifyRiskWithOpenAI({
      transcript: "caller transcript",
      fetchImpl: async () =>
        Response.json({
          output_text: JSON.stringify({ unexpected: "field" }),
        }),
      env: {
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_RISK_CLASSIFIER_MODEL: "test-model",
      },
    });
    const upstream = await classifyRiskWithOpenAI({
      transcript: "caller transcript",
      fetchImpl: async () => new Response("upstream failed", { status: 500 }),
      env: {
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_RISK_CLASSIFIER_MODEL: "test-model",
      },
    });
    const failed = await classifyRiskWithOpenAI({
      transcript: "caller transcript",
      fetchImpl: async () => {
        throw new Error("network failed");
      },
      env: {
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_RISK_CLASSIFIER_MODEL: "test-model",
      },
    });

    expect(invalid).toMatchObject({
      used: false,
      fallback: true,
      reason: "OPENAI_CLASSIFIER_INVALID_OUTPUT",
    });
    expect(upstream).toMatchObject({
      used: false,
      fallback: true,
      reason: "OPENAI_CLASSIFIER_UPSTREAM_ERROR",
    });
    expect(failed).toMatchObject({
      used: false,
      fallback: true,
      reason: "OPENAI_CLASSIFIER_FAILED",
    });
  });

  it("falls back deterministically when OpenAI times out", async () => {
    const timeout = await classifyRiskWithOpenAI({
      transcript: "caller transcript",
      fetchImpl: async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
      timeoutMs: 1,
      env: {
        OPENAI_API_KEY: "test-openai-key",
        OPENAI_RISK_CLASSIFIER_MODEL: "test-model",
      },
    });

    expect(timeout).toMatchObject({
      used: false,
      fallback: true,
      reason: "OPENAI_CLASSIFIER_TIMEOUT",
    });
  });

  it("returns a safe ElevenLabs fallback when fetch throws", async () => {
    const credentialFixture = ["test", "credential", "fixture"].join("-");
    const agentFixture = "agent_test";
    const result = await requestElevenLabsSignedUrl({
      apiKey: credentialFixture,
      agentId: agentFixture,
      fetchImpl: async () => {
        throw new Error("network failed");
      },
    });
    const serialized = JSON.stringify(result);

    expect(result).toMatchObject({
      success: false,
      code: "ELEVENLABS_REQUEST_FAILED",
    });
    expect(serialized).not.toContain(credentialFixture);
    expect(serialized).not.toContain(agentFixture);
  });

  it("fails closed for unverifiable Twilio webhook signatures", () => {
    expect(
      validateTwilioWebhookSignature({
        authToken: undefined,
        signature: undefined,
        url: "https://example.com/api/twilio",
        params: new URLSearchParams("CallSid=CA123"),
      }),
    ).toMatchObject({
      valid: false,
      reason: "TWILIO_SIGNATURE_NOT_CONFIGURED",
    });
  });

  it("validates matching Twilio webhook signatures and rejects mismatches", () => {
    const url = "https://example.com/api/twilio";
    const params = new URLSearchParams({
      CallSid: "CA123",
      From: "+16505550109",
    });
    const base = [...params.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .reduce((current, [key, value]) => `${current}${key}${value}`, url);
    const signature = createHmac("sha1", "test-token")
      .update(base)
      .digest("base64");

    expect(
      validateTwilioWebhookSignature({
        authToken: "test-token",
        signature,
        url,
        params,
      }),
    ).toMatchObject({
      valid: true,
    });
    expect(
      validateTwilioWebhookSignature({
        authToken: "test-token",
        signature: "not-a-valid-signature",
        url,
        params,
      }),
    ).toMatchObject({
      valid: false,
      reason: "TWILIO_SIGNATURE_MISMATCH",
    });
  });

  it("parses Twilio voice webhooks into safe normalized events", () => {
    const event = parseTwilioVoiceWebhook(
      new URLSearchParams({
        CallSid: "CA123",
        From: "+16505550109",
        To: "+16505550113",
        CallStatus: "ringing",
        SpeechResult: "My OTP is 123456",
      }),
    );

    expect(event).toMatchObject({
      provider: "twilio",
      callSid: "CA123",
      from: "+16505550109",
      to: "+16505550113",
      callStatus: "ringing",
      transcript: "My OTP is [REDACTED_OTP]",
    });
  });

  it("handles Twilio webhooks with no speech result", () => {
    const event = parseTwilioVoiceWebhook(
      new URLSearchParams({
        CallSid: "CA124",
        From: "+16505550109",
        To: "+16505550113",
        CallStatus: "completed",
      }),
    );

    expect(event).toMatchObject({
      provider: "twilio",
      callSid: "CA124",
      callStatus: "completed",
    });
    expect(event.transcript).toBeUndefined();
  });

  it("reads Twilio webhook configuration without exposing the auth token", () => {
    const config = readTwilioWebhookConfig({
      TWILIO_AUTH_TOKEN: "test-twilio-token",
      TWILIO_PHONE_NUMBER: "+16505550113",
    });
    const serialized = JSON.stringify(config);

    expect(config).toMatchObject({
      configured: true,
      phoneNumber: "+16505550113",
    });
    expect(serialized).not.toContain("test-twilio-token");
    expect(serialized).not.toContain("TWILIO_AUTH_TOKEN");
  });

  it("marks Twilio transfer as an experimental stub without exposing secrets", () => {
    const stub = createExperimentalTwilioTransferStub({
      callSid: "CA123",
      toNumber: "+16505550114",
      env: {
        TWILIO_AUTH_TOKEN: "test-twilio-token",
        TWILIO_PHONE_NUMBER: "+16505550113",
      },
    });
    const serialized = JSON.stringify(stub);

    expect(stub).toMatchObject({
      provider: "twilio",
      status: "experimental_stub_not_integrated",
      transfer: {
        enabled: false,
        experimental: true,
      },
    });
    expect(serialized).not.toContain("test-twilio-token");
    expect(serialized).not.toContain("TWILIO_AUTH_TOKEN");
  });
});

describe("report package inference", () => {
  const baseReportInput = {
    callId: "call-inference",
    decision: "BLOCK_AND_REPORT" as const,
    callerNumber: "+16505550109",
    startedAt: "2026-06-21T01:00:00.000Z",
    endedAt: "2026-06-21T01:02:00.000Z",
    ledgerEntryHash: "a".repeat(64),
    signatureHash: "b".repeat(64),
  };

  it("infers bank credential requests and known-signature scam type", () => {
    const report = createScamReportPackage({
      ...baseReportInput,
      transcript:
        "This is the bank fraud department. Share your password and OTP 123456.",
      triggeredSignals: ["known_signature_match"],
    });

    expect(report).toMatchObject({
      claimedIdentity: "Bank fraud department",
      requestedAction: "Share account credential or one-time code",
      suspectedScamType: "known repeated scam script",
    });
    expect(JSON.stringify(report)).not.toContain("123456");
  });

  it("infers remote access and default scam labels with no signal snippets", () => {
    const report = createScamReportPackage({
      ...baseReportInput,
      transcript: "Install remote access so I can check your device.",
      triggeredSignals: [],
    });

    expect(report).toMatchObject({
      claimedIdentity: "Unknown caller",
      requestedAction: "Grant remote device access",
      suspectedScamType: "suspected phone scam",
    });
    expect(report.evidenceSnippets).toHaveLength(1);
  });
});
