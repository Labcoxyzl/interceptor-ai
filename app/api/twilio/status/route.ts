import { saveCaregiverAlertDelivery } from "@/app/api/_lib/caregiver-alert-store";
import { fail, ok, validationFailure } from "@/app/api/_lib/responses";
import { getTelegramRegistrationByProtectedNumber } from "@/app/api/_lib/telegram-store";
import { classifyTranscript, evaluateDecision } from "@/app/api/_lib/trust-engine";
import { findElevenLabsConversationForTwilioCall } from "@/integrations/elevenlabs-conversations";
import { extractElevenLabsCallDetails } from "@/integrations/elevenlabs-webhooks";
import {
  maskProtectedNumber,
  normalizeProtectedNumber,
  sendTelegramCaregiverAlert,
} from "@/integrations/telegram";
import {
  parseTwilioStatusWebhook,
  validateTwilioWebhookSignature,
} from "@/integrations/twilio-webhooks";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const rawBody = await request.text();
  const params = new URLSearchParams(rawBody);
  const signature = validateTwilioWebhookSignature({
    authToken: process.env.TWILIO_AUTH_TOKEN,
    signature: request.headers.get("x-twilio-signature") ?? undefined,
    url: request.url,
    params,
  });

  if (!signature.valid) {
    const reason = signature.reason ?? "TWILIO_SIGNATURE_MISMATCH";

    return fail(
      reason,
      "Twilio status webhook authentication failed.",
      reason === "TWILIO_SIGNATURE_NOT_CONFIGURED" ? 503 : 401,
    );
  }

  try {
    const status = parseTwilioStatusWebhook(params);

    if (status.callStatus !== "completed") {
      return ok({
        notification: "ignored_call_status",
        callSid: status.callSid,
        callStatus: status.callStatus,
      });
    }

    const protectedNumber =
      normalizeProtectedNumber(status.to) ??
      normalizeProtectedNumber(process.env.TWILIO_PHONE_NUMBER ?? "");

    if (!protectedNumber) {
      return ok({
        notification: "skipped_missing_protected_number",
        callSid: status.callSid,
      });
    }

    const registration = await getTelegramRegistrationByProtectedNumber(protectedNumber);

    if (!registration) {
      return ok({
        notification: "skipped_no_registration",
        callSid: status.callSid,
        protectedNumberMasked: maskProtectedNumber(protectedNumber),
      });
    }

    const config = readRequiredConfig();

    if (!config) {
      return fail(
        "TWILIO_STATUS_FALLBACK_NOT_CONFIGURED",
        "Twilio status fallback is missing required provider configuration.",
        503,
      );
    }

    const conversation = await findElevenLabsConversationForTwilioCall({
      apiKey: config.elevenLabsApiKey,
      agentId: config.elevenLabsAgentId,
      callSid: status.callSid,
      from: status.from,
      to: protectedNumber,
      callDurationSeconds: status.callDurationSeconds,
      maxAttempts: 4,
    });

    if (!conversation) {
      return ok({
        notification: "skipped_transcript_not_ready",
        callSid: status.callSid,
        protectedNumberMasked: maskProtectedNumber(protectedNumber),
        chatId: registration.chatId,
      });
    }

    const details = extractElevenLabsCallDetails(
      {
        type: "post_call_transcription",
        data: conversation,
      },
      { fallbackProtectedNumber: protectedNumber },
    );
    const transcriptInput =
      details.transcript.length > 0
        ? details.transcript
        : (details.summary ?? "No transcript text was provided by ElevenLabs.");
    const risk = classifyTranscript({
      callId: conversation.conversation_id,
      transcript: transcriptInput,
    });
    const decision = evaluateDecision({
      callId: conversation.conversation_id,
      risk,
    });
    const telegramResult = await sendTelegramCaregiverAlert({
      botToken: config.telegramBotToken,
      chatId: registration.chatId,
      callId: conversation.conversation_id,
      protectedNumber,
      callerNumber: details.callerNumber ?? status.from,
      decision: decision.decision,
      riskLevel: risk.riskLevel,
      summary: details.summary ?? risk.transcriptSummary,
      riskSignals: risk.signals,
      transcriptAvailable: details.transcript.length > 0,
      dashboardUrl: buildDashboardUrl(conversation.conversation_id),
    });

    if (!telegramResult.ok) {
      console.warn("Telegram caregiver alert send failed from Twilio status fallback", {
        callSid: status.callSid,
        conversationId: conversation.conversation_id,
        status: telegramResult.status,
        reason: telegramResult.reason,
      });

      return ok({
        notification: "telegram_send_failed",
        callSid: status.callSid,
        conversationId: conversation.conversation_id,
        chatId: registration.chatId,
      });
    }

    try {
      await saveCaregiverAlertDelivery({
        conversationId: conversation.conversation_id,
        chatId: registration.chatId,
        protectedNumber,
      });
    } catch (error) {
      console.error("Caregiver alert authorization could not be stored", {
        callSid: status.callSid,
        conversationId: conversation.conversation_id,
        reason: error instanceof Error ? error.message : "unknown",
      });

      return fail(
        "CAREGIVER_ALERT_DELIVERY_STORE_FAILED",
        "Caregiver alert was sent, but transcript access could not be prepared safely.",
        503,
      );
    }

    return ok({
      notification: "sent",
      callSid: status.callSid,
      conversationId: conversation.conversation_id,
      chatId: registration.chatId,
      protectedNumberMasked: maskProtectedNumber(protectedNumber),
      riskLevel: risk.riskLevel,
      decision: decision.decision,
      telegramMessageId: telegramResult.messageId,
    });
  } catch (error) {
    return validationFailure(error);
  }
}

function readRequiredConfig() {
  const elevenLabsApiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const elevenLabsAgentId = process.env.ELEVENLABS_AGENT_ID?.trim();
  const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN?.trim();

  if (!elevenLabsApiKey || !elevenLabsAgentId || !telegramBotToken) {
    return null;
  }

  return {
    elevenLabsApiKey,
    elevenLabsAgentId,
    telegramBotToken,
  };
}

function buildDashboardUrl(callId: string) {
  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.APP_URL?.trim() || "";

  if (!baseUrl) {
    return undefined;
  }

  return `${baseUrl.replace(/\/$/, "")}/monitor?callId=${encodeURIComponent(callId)}`;
}
