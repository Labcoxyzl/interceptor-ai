import { saveCaregiverAlertDelivery } from "@/app/api/_lib/caregiver-alert-store";
import { finalizeMonitorSessionFromPostCall } from "@/app/api/_lib/live-monitor-store";
import { fail, ok, RequestValidationError, validationFailure } from "@/app/api/_lib/responses";
import { getTelegramRegistrationByProtectedNumber } from "@/app/api/_lib/telegram-store";
import { classifyTranscript, evaluateDecision } from "@/app/api/_lib/trust-engine";
import {
  elevenLabsWebhookEventSchema,
  extractElevenLabsCallDetails,
  verifyElevenLabsWebhookSignature,
} from "@/integrations/elevenlabs-webhooks";
import { maskProtectedNumber, sendTelegramCaregiverAlert } from "@/integrations/telegram";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const rawBody = await request.text();
  const signature = verifyElevenLabsWebhookSignature(request.headers, rawBody);

  if (!signature.valid) {
    const reason = signature.reason;

    return fail(
      reason,
      "ElevenLabs webhook authentication failed.",
      reason === "ELEVENLABS_WEBHOOK_SECRET_NOT_CONFIGURED" ? 503 : 401,
    );
  }

  try {
    const event = elevenLabsWebhookEventSchema.parse(parseJsonBody(rawBody));

    if (event.type !== "post_call_transcription") {
      return ok({
        notification: "ignored_event_type",
        eventType: event.type,
      });
    }

    const details = extractElevenLabsCallDetails(event, {
      fallbackProtectedNumber: process.env.TWILIO_PHONE_NUMBER,
    });

    if (!details.protectedNumber) {
      return ok({
        notification: "skipped_missing_protected_number",
        callId: details.callId,
      });
    }

    const transcriptInput =
      details.transcript.length > 0
        ? details.transcript
        : (details.summary ?? "No transcript text was provided by ElevenLabs.");
    const risk = classifyTranscript({
      callId: details.callId,
      transcript: transcriptInput,
    });
    const decision = evaluateDecision({
      callId: details.callId,
      risk,
    });

    try {
      await finalizeMonitorSessionFromPostCall({
        conversationId: details.callId,
        callSid: details.callSid,
        agentId: event.data.agent_id,
        protectedNumber: details.protectedNumber,
        callerNumber: details.callerNumber,
        riskLevel: risk.riskLevel,
        riskScore: risk.score,
        decision: decision.decision,
        transcript: details.transcript,
        signals: risk.signals.map((signal) => ({
          type: signal.type,
          score: signal.score,
          evidence: signal.evidence,
        })),
      });
    } catch (error) {
      console.warn("Live monitor post-call reconciliation failed", {
        callId: details.callId,
        reason: error instanceof Error ? error.message : "Unknown error",
      });
    }

    const registration = await getTelegramRegistrationByProtectedNumber(
      details.protectedNumber,
    );

    if (!registration) {
      return ok({
        notification: "skipped_no_registration",
        callId: details.callId,
        protectedNumberMasked: maskProtectedNumber(details.protectedNumber),
      });
    }

    const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();

    if (!botToken) {
      return fail(
        "TELEGRAM_BOT_TOKEN_NOT_CONFIGURED",
        "Telegram bot token is not configured.",
        503,
      );
    }

    const telegramResult = await sendTelegramCaregiverAlert({
      botToken,
      chatId: registration.chatId,
      callId: details.callId,
      protectedNumber: details.protectedNumber,
      callerNumber: details.callerNumber ?? "Unknown",
      decision: decision.decision,
      riskLevel: risk.riskLevel,
      summary: details.summary ?? risk.transcriptSummary,
      riskSignals: risk.signals,
      transcriptAvailable: details.transcript.length > 0,
      dashboardUrl: buildDashboardUrl(details.callId),
    });

    if (!telegramResult.ok) {
      console.warn("Telegram caregiver alert send failed", {
        callId: details.callId,
        status: telegramResult.status,
        reason: telegramResult.reason,
      });

      return ok({
        notification: "telegram_send_failed",
        callId: details.callId,
        protectedNumberMasked: maskProtectedNumber(details.protectedNumber),
        chatId: registration.chatId,
      });
    }

    try {
      await saveCaregiverAlertDelivery({
        conversationId: details.callId,
        chatId: registration.chatId,
        protectedNumber: details.protectedNumber,
      });
    } catch (error) {
      console.error("Caregiver alert authorization could not be stored", {
        callId: details.callId,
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
      callId: details.callId,
      protectedNumberMasked: maskProtectedNumber(details.protectedNumber),
      chatId: registration.chatId,
      riskLevel: risk.riskLevel,
      decision: decision.decision,
      telegramMessageId: telegramResult.messageId,
    });
  } catch (error) {
    return validationFailure(error);
  }
}

function parseJsonBody(rawBody: string) {
  try {
    return JSON.parse(rawBody) as unknown;
  } catch {
    throw new RequestValidationError("Request body must be valid JSON.");
  }
}

function buildDashboardUrl(callId: string) {
  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.APP_URL?.trim() || "";

  if (!baseUrl) {
    return undefined;
  }

  return `${baseUrl.replace(/\/$/, "")}/monitor?callId=${encodeURIComponent(callId)}`;
}
