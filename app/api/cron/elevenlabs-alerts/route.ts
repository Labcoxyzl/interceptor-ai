import {
  getCaregiverAlertDelivery,
  saveCaregiverAlertDelivery,
} from "@/app/api/_lib/caregiver-alert-store";
import { fail, ok } from "@/app/api/_lib/responses";
import { getTelegramRegistrationByProtectedNumber } from "@/app/api/_lib/telegram-store";
import { classifyTranscript, evaluateDecision } from "@/app/api/_lib/trust-engine";
import {
  getElevenLabsConversationDetail,
  listRecentElevenLabsConversations,
} from "@/integrations/elevenlabs-conversations";
import { extractElevenLabsCallDetails } from "@/integrations/elevenlabs-webhooks";
import { sendTelegramCaregiverAlert } from "@/integrations/telegram";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");

  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return fail("CRON_UNAUTHORIZED", "Cron authentication failed.", 401);
  }

  const config = readRequiredConfig();

  if (!config) {
    return fail(
      "ELEVENLABS_ALERT_CRON_NOT_CONFIGURED",
      "ElevenLabs alert cron is missing required provider configuration.",
      503,
    );
  }

  const conversations = await listRecentElevenLabsConversations({
    apiKey: config.elevenLabsApiKey,
    agentId: config.elevenLabsAgentId,
    pageSize: 20,
  });
  const result = {
    scanned: conversations.length,
    sent: 0,
    duplicates: 0,
    skipped: 0,
    failed: 0,
  };

  for (const conversation of conversations) {
    if (isProcessingStatus(conversation.status)) {
      result.skipped += 1;
      continue;
    }

    if (await getCaregiverAlertDelivery(conversation.conversation_id)) {
      result.duplicates += 1;
      continue;
    }

    const detail = await getElevenLabsConversationDetail({
      apiKey: config.elevenLabsApiKey,
      conversationId: conversation.conversation_id,
    });
    const details = extractElevenLabsCallDetails(
      {
        type: "post_call_transcription",
        data: detail,
      },
      { fallbackProtectedNumber: config.protectedNumber },
    );

    if (!details.protectedNumber || details.transcript.length === 0) {
      result.skipped += 1;
      continue;
    }

    const registration = await getTelegramRegistrationByProtectedNumber(
      details.protectedNumber,
    );

    if (!registration) {
      result.skipped += 1;
      continue;
    }

    const risk = classifyTranscript({
      callId: detail.conversation_id,
      transcript: details.transcript,
    });
    const decision = evaluateDecision({
      callId: detail.conversation_id,
      risk,
    });
    const telegramResult = await sendTelegramCaregiverAlert({
      botToken: config.telegramBotToken,
      chatId: registration.chatId,
      callId: detail.conversation_id,
      protectedNumber: details.protectedNumber,
      callerNumber: details.callerNumber ?? "Unknown",
      decision: decision.decision,
      riskLevel: risk.riskLevel,
      summary: details.summary ?? risk.transcriptSummary,
      riskSignals: risk.signals,
      transcriptAvailable: true,
      dashboardUrl: buildDashboardUrl(detail.conversation_id),
    });

    if (!telegramResult.ok) {
      result.failed += 1;
      continue;
    }

    await saveCaregiverAlertDelivery({
      conversationId: detail.conversation_id,
      chatId: registration.chatId,
      protectedNumber: details.protectedNumber,
    });
    result.sent += 1;
  }

  return ok(result);
}

function readRequiredConfig() {
  const elevenLabsApiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const elevenLabsAgentId = process.env.ELEVENLABS_AGENT_ID?.trim();
  const telegramBotToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const protectedNumber = process.env.TWILIO_PHONE_NUMBER?.trim();

  if (!elevenLabsApiKey || !elevenLabsAgentId || !telegramBotToken || !protectedNumber) {
    return null;
  }

  return {
    elevenLabsApiKey,
    elevenLabsAgentId,
    telegramBotToken,
    protectedNumber,
  };
}

function isProcessingStatus(status: string | undefined) {
  return ["initiated", "processing", "in_progress"].includes(status ?? "");
}

function buildDashboardUrl(callId: string) {
  const baseUrl =
    process.env.NEXT_PUBLIC_APP_URL?.trim() || process.env.APP_URL?.trim() || "";

  if (!baseUrl) {
    return undefined;
  }

  return `${baseUrl.replace(/\/$/, "")}/monitor?callId=${encodeURIComponent(callId)}`;
}
