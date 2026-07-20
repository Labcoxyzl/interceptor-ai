import { z } from "zod";

import { getCaregiverAlertDelivery } from "@/app/api/_lib/caregiver-alert-store";
import { listMonitorTranscriptEventsByConversationId } from "@/app/api/_lib/live-monitor-store";
import {
  getTelegramRegistration,
  hasPendingTelegramSetup,
  markTelegramSetupPending,
  saveTelegramRegistration,
} from "@/app/api/_lib/telegram-store";
import { getElevenLabsConversationDetail } from "@/integrations/elevenlabs-conversations";

const telegramChatSchema = z.object({
  id: z.union([z.number().int(), z.string().min(1)]),
  type: z.string().trim().min(1).max(40),
  username: z.string().trim().min(1).max(120).optional(),
  first_name: z.string().trim().min(1).max(120).optional(),
});

const telegramMessageSchema = z.object({
  message_id: z.number().int(),
  date: z.number().int(),
  text: z.string().trim().max(4096).optional(),
  chat: telegramChatSchema,
});

const telegramUserSchema = z.object({
  id: z.union([z.number().int(), z.string().min(1)]),
  is_bot: z.boolean().optional(),
  first_name: z.string().trim().min(1).max(120).optional(),
  username: z.string().trim().min(1).max(120).optional(),
});

const telegramCallbackQuerySchema = z.object({
  id: z.string().trim().min(1).max(256),
  data: z.string().trim().min(1).max(64).optional(),
  from: telegramUserSchema,
  message: telegramMessageSchema.omit({ text: true }).optional(),
});

export const telegramUpdateSchema = z.object({
  update_id: z.number().int(),
  message: telegramMessageSchema.optional(),
  callback_query: telegramCallbackQuerySchema.optional(),
});

type TelegramChat = z.infer<typeof telegramChatSchema>;
type TelegramCallbackQuery = z.infer<typeof telegramCallbackQuerySchema>;
type TelegramAlertEvidence = {
  label?: string;
  type?: string;
  evidence?: string[];
};
export type TelegramWebhookReply =
  | {
      method: "sendMessage";
      chat_id: string | number;
      text: string;
    }
  | {
      method: "answerCallbackQuery";
      callback_query_id: string;
      text: string;
      show_alert?: boolean;
    };

const setupUsage =
  "Send /setup followed by the protected number in E.164 format, for example /setup +16505550100. /register works too.";

export function verifyTelegramWebhookSecret(headers: Headers, env: NodeJS.ProcessEnv = process.env) {
  const configuredSecret = env.TELEGRAM_WEBHOOK_SECRET?.trim();

  if (!configuredSecret) {
    if (env.NODE_ENV !== "production") {
      return {
        valid: true,
        reason: "TELEGRAM_WEBHOOK_SECRET_NOT_CONFIGURED_LOCAL_ONLY" as const,
      };
    }

    return {
      valid: false,
      reason: "TELEGRAM_WEBHOOK_SECRET_NOT_CONFIGURED" as const,
    };
  }

  const receivedSecret = headers.get("x-telegram-bot-api-secret-token")?.trim();

  if (receivedSecret !== configuredSecret) {
    return {
      valid: false,
      reason: "TELEGRAM_WEBHOOK_SECRET_MISMATCH" as const,
    };
  }

  return {
    valid: true,
    reason: undefined,
  };
}

export function verifyTelegramUpdateAccess(
  input: unknown,
  env: NodeJS.ProcessEnv = process.env,
) {
  const update = telegramUpdateSchema.parse(input);
  const chat = update.message?.chat ?? update.callback_query?.message?.chat;

  if (!chat) {
    return { valid: true as const, reason: undefined };
  }

  if (chat.type !== "private") {
    return {
      valid: false as const,
      status: 403 as const,
      reason: "TELEGRAM_PRIVATE_CHAT_REQUIRED" as const,
    };
  }

  const configuredIds = (
    env.TELEGRAM_ALLOWED_CHAT_IDS ?? env.TELEGRAM_ALLOWED_CHAT_ID ?? ""
  )
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  if (configuredIds.length === 0) {
    if (env.NODE_ENV !== "production") {
      return {
        valid: true as const,
        reason: "TELEGRAM_CHAT_ALLOWLIST_NOT_CONFIGURED_LOCAL_ONLY" as const,
      };
    }

    return {
      valid: false as const,
      status: 503 as const,
      reason: "TELEGRAM_CHAT_ALLOWLIST_NOT_CONFIGURED" as const,
    };
  }

  if (!configuredIds.includes(String(chat.id))) {
    return {
      valid: false as const,
      status: 403 as const,
      reason: "TELEGRAM_CHAT_NOT_ALLOWED" as const,
    };
  }

  return { valid: true as const, reason: undefined };
}

export function normalizeProtectedNumber(input: string) {
  const compacted = input.replace(/[\s().-]/g, "");

  if (!/^\+[1-9]\d{7,14}$/.test(compacted)) {
    return null;
  }

  return compacted;
}

export function maskProtectedNumber(phoneE164: string) {
  const visiblePrefix = phoneE164.slice(0, Math.min(3, phoneE164.length));
  const visibleSuffix = phoneE164.slice(-4);

  return `${visiblePrefix} **** ${visibleSuffix}`;
}

export async function handleTelegramSetupUpdate(input: unknown) {
  const update = telegramUpdateSchema.parse(input);
  const callbackQuery = update.callback_query;

  if (callbackQuery) {
    if (parseCallbackData(callbackQuery.data).action === "tx") {
      return handleTranscriptCallback(callbackQuery);
    }

    return createTelegramCallbackAnswer(
      callbackQuery.id,
      describeTelegramCallbackAction(callbackQuery.data),
    );
  }

  const message = update.message;

  if (!message?.text) {
    return null;
  }

  const chatId = String(message.chat.id);
  const text = message.text.trim();
  const [command, ...args] = text.split(/\s+/);
  const setupArgument = args.join(" ");
  const normalizedCommand = command.toLowerCase().split("@")[0];
  const isStartCommand = normalizedCommand === "/start";
  const isHelpCommand = normalizedCommand === "/help" || (isStartCommand && !setupArgument);
  const isSetupCommand =
    ["/setup", "/register"].includes(normalizedCommand) ||
    (isStartCommand && Boolean(setupArgument));
  const isStatusCommand = normalizedCommand === "/status";

  if (isHelpCommand) {
    return createTelegramReply(message.chat, telegramHelpText());
  }

  if (isStatusCommand) {
    const registration = await getTelegramRegistration(chatId);

    return createTelegramReply(
      message.chat,
      registration
        ? `Interceptor caregiver setup is active for ${maskProtectedNumber(registration.protectedNumber)}.`
        : `No protected number is registered yet. ${setupUsage}`,
    );
  }

  if (isSetupCommand && !setupArgument) {
    await markTelegramSetupPending(chatId);

    return createTelegramReply(
      message.chat,
      "Send the protected number in E.164 format, for example +16505550100.",
    );
  }

  if (isSetupCommand) {
    return saveProtectedNumberFromTelegram(message.chat, setupArgument);
  }

  if (await hasPendingTelegramSetup(chatId)) {
    return saveProtectedNumberFromTelegram(message.chat, text);
  }

  return createTelegramReply(
    message.chat,
    `I can help register this chat for caregiver alerts. ${setupUsage}`,
  );
}

function telegramHelpText() {
  return [
    "Interceptor Telegram setup",
    "",
    "/setup +16505550100 - save this chat for caregiver alerts",
    "/setup - start setup, then send the protected number",
    "/status - show the current registration",
    "",
    "Use E.164 format for phone numbers, for example +16505550100.",
  ].join("\n");
}

async function saveProtectedNumberFromTelegram(chat: TelegramChat, candidate: string) {
  const protectedNumber = normalizeProtectedNumber(candidate);

  if (!protectedNumber) {
    return createTelegramReply(
      chat,
      `Use E.164 format, for example +16505550100. ${setupUsage}`,
    );
  }

  await saveTelegramRegistration({
    chatId: String(chat.id),
    chatType: chat.type,
    username: chat.username,
    firstName: chat.first_name,
    protectedNumber,
  });

  return createTelegramReply(
    chat,
    `Protected number saved: ${maskProtectedNumber(protectedNumber)}. This chat will receive Interceptor caregiver alerts.`,
  );
}

async function handleTranscriptCallback(
  callbackQuery: TelegramCallbackQuery,
): Promise<TelegramWebhookReply> {
  const { callId } = parseCallbackData(callbackQuery.data);
  const chatId = callbackQuery.message?.chat.id;

  if (!callId || chatId === undefined) {
    return createTelegramCallbackAnswer(
      callbackQuery.id,
      "Transcript is not available for this alert.",
      true,
    );
  }

  const delivery = await getCaregiverAlertDelivery(callId).catch((error) => {
    console.warn("Telegram transcript authorization lookup failed", {
      callId,
      reason: error instanceof Error ? error.message : "unknown",
    });

    return null;
  });

  if (!delivery || delivery.chatId !== String(chatId)) {
    return createTelegramCallbackAnswer(
      callbackQuery.id,
      "Transcript is not available for this alert.",
      true,
    );
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();

  if (!botToken) {
    return createTelegramCallbackAnswer(
      callbackQuery.id,
      "Transcript lookup is not configured.",
      true,
    );
  }

  const storedTranscriptText = await getStoredTranscriptMessage(callId).catch(
    (error) => {
      console.warn("Stored Telegram transcript lookup failed", {
        callId,
        reason: error instanceof Error ? error.message : "unknown",
      });

      return null;
    },
  );

  if (storedTranscriptText) {
    const sent = await sendTelegramBotMessage({
      botToken,
      chatId: String(chatId),
      text: storedTranscriptText,
    });

    return createTelegramCallbackAnswer(
      callbackQuery.id,
      sent.ok ? "Transcript sent." : "Could not send transcript.",
      !sent.ok,
    );
  }

  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();

  if (!apiKey) {
    return createTelegramCallbackAnswer(
      callbackQuery.id,
      "Transcript lookup is not configured.",
      true,
    );
  }

  try {
    const conversation = await getElevenLabsConversationDetail({
      apiKey,
      conversationId: callId,
    });
    const transcriptText = formatTranscriptMessage(callId, conversation.transcript ?? []);

    if (!transcriptText) {
      return createTelegramCallbackAnswer(
        callbackQuery.id,
        "Transcript is not available yet.",
        true,
      );
    }

    const sent = await sendTelegramBotMessage({
      botToken,
      chatId: String(chatId),
      text: transcriptText,
    });

    return createTelegramCallbackAnswer(
      callbackQuery.id,
      sent.ok ? "Transcript sent." : "Could not send transcript.",
      !sent.ok,
    );
  } catch (error) {
    console.warn("Telegram transcript callback failed", {
      callId,
      reason: error instanceof Error ? error.message : "unknown",
    });

    return createTelegramCallbackAnswer(
      callbackQuery.id,
      "Transcript is not available yet.",
      true,
    );
  }
}

async function getStoredTranscriptMessage(callId: string) {
  const events = await listMonitorTranscriptEventsByConversationId(callId);
  const transcript = events.map((event) => ({
    speaker: event.speaker,
    text: event.text,
  }));

  return formatTranscriptMessage(callId, transcript);
}

function createTelegramReply(chat: TelegramChat, text: string): TelegramWebhookReply {
  return {
    method: "sendMessage",
    chat_id: chat.id,
    text,
  };
}

function createTelegramCallbackAnswer(
  callbackQueryId: string,
  text: string,
  showAlert = false,
): TelegramWebhookReply {
  return {
    method: "answerCallbackQuery",
    callback_query_id: callbackQueryId,
    text,
    show_alert: showAlert || undefined,
  };
}

function parseCallbackData(data: string | undefined) {
  if (!data) {
    return { action: "", callId: "" };
  }

  const [action, ...callIdParts] = data.split(":");

  return {
    action,
    callId: callIdParts.join(":"),
  };
}

function describeTelegramCallbackAction(data: string | undefined) {
  if (!data) {
    return "Action received.";
  }

  const [action] = data.split(":");

  switch (action) {
    case "tx":
      return "Transcript requested.";
    case "fp":
      return "False positive noted.";
    case "wl":
      return "Whitelist confirmation requested.";
    case "rb":
      return "Report and block requested.";
    default:
      return "Action received.";
  }
}

export async function sendTelegramCaregiverAlert(input: {
  botToken: string;
  chatId: string;
  callId: string;
  protectedNumber: string;
  callerNumber: string;
  decision: string;
  riskLevel: string;
  summary: string;
  riskSignals?: TelegramAlertEvidence[];
  transcriptAvailable: boolean;
  dashboardUrl?: string;
  fetchImpl?: typeof fetch;
}) {
  return sendTelegramBotMessage({
    botToken: input.botToken,
    chatId: input.chatId,
    text: formatCaregiverAlertText(input),
    replyMarkup: {
      inline_keyboard: buildCaregiverAlertKeyboard(input),
    },
    fetchImpl: input.fetchImpl,
  });
}

async function sendTelegramBotMessage(input: {
  botToken: string;
  chatId: string;
  text: string;
  replyMarkup?: unknown;
  fetchImpl?: typeof fetch;
}) {
  const fetchImpl = input.fetchImpl ?? fetch;
  const response = await fetchImpl(
    `https://api.telegram.org/bot${input.botToken}/sendMessage`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        chat_id: input.chatId,
        text: input.text,
        ...(input.replyMarkup ? { reply_markup: input.replyMarkup } : {}),
      }),
    },
  );
  const payload = (await response.json().catch(() => undefined)) as
    | {
        ok?: boolean;
        result?: {
          message_id?: number;
        };
      }
    | undefined;

  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false as const,
      status: response.status,
      reason: "TELEGRAM_SEND_MESSAGE_FAILED" as const,
    };
  }

  return {
    ok: true as const,
    messageId: payload.result?.message_id,
  };
}

function formatCaregiverAlertText(input: {
  protectedNumber: string;
  callerNumber: string;
  decision: string;
  riskLevel: string;
  summary: string;
  riskSignals?: TelegramAlertEvidence[];
}) {
  const messageLines = [
    "Incoming call screened for Nancy",
    "",
    `Protected line: ${maskProtectedNumber(input.protectedNumber)}`,
    `Caller: ${formatAlertPhone(input.callerNumber)}`,
    `Status: ${formatDecision(input.decision)}`,
    `Risk: ${input.riskLevel}`,
    "",
    `Summary: ${input.summary}`,
  ];
  const evidenceLines = formatAlertEvidenceLines(input.riskSignals);

  if (evidenceLines.length === 0) {
    return messageLines.join("\n");
  }

  return [...messageLines, "", "Why flagged:", ...evidenceLines].join("\n");
}

function formatTranscriptMessage(
  callId: string,
  transcript: Array<Record<string, unknown>>,
) {
  const turns = transcript
    .flatMap((turn) => {
      const text =
        getTranscriptString(turn, "message") ??
        getTranscriptString(turn, "text") ??
        getTranscriptString(turn, "transcript");

      if (!text) {
        return [];
      }

      const role = (
        getTranscriptString(turn, "role") ??
        getTranscriptString(turn, "speaker") ??
        getTranscriptString(turn, "source") ??
        ""
      ).toLowerCase();

      return [`${formatTranscriptSpeaker(role)}: ${text}`];
    })
    .slice(0, 40);

  if (turns.length === 0) {
    return null;
  }

  return ["Transcript", "", `Call: ${callId}`, "", ...turns].join("\n").slice(0, 3_900);
}

function getTranscriptString(record: Record<string, unknown>, key: string) {
  const value = record[key];

  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function formatTranscriptSpeaker(role: string) {
  if (["user", "human", "caller", "customer"].some((candidate) => role.includes(candidate))) {
    return "Caller";
  }

  if (["agent", "assistant", "ai"].some((candidate) => role.includes(candidate))) {
    return "Jane";
  }

  return "System";
}

function formatAlertPhone(phone: string) {
  const normalizedPhone = normalizeProtectedNumber(phone);

  return normalizedPhone ? maskProtectedNumber(normalizedPhone) : "Unknown";
}

function buildCaregiverAlertKeyboard(input: {
  callId: string;
  transcriptAvailable: boolean;
  dashboardUrl?: string;
}) {
  const firstRow = input.transcriptAvailable
    ? [
        { text: "Transcript", callback_data: createCallbackData("tx", input.callId) },
        { text: "False Positive", callback_data: createCallbackData("fp", input.callId) },
      ]
    : [{ text: "False Positive", callback_data: createCallbackData("fp", input.callId) }];
  const rows = [
    firstRow,
    [
      { text: "Whitelist", callback_data: createCallbackData("wl", input.callId) },
      { text: "Report + Block", callback_data: createCallbackData("rb", input.callId) },
    ],
  ];

  if (input.dashboardUrl) {
    return [
      ...rows,
      [
        {
          text: "Open Dashboard",
          url: input.dashboardUrl,
        },
      ],
    ];
  }

  return rows;
}

function createCallbackData(action: string, callId: string) {
  return `${action}:${callId}`.slice(0, 64);
}

function formatAlertEvidenceLines(riskSignals: TelegramAlertEvidence[] | undefined) {
  if (!riskSignals) {
    return [];
  }

  const lines = riskSignals.flatMap((signal) => {
    const evidence = signal.evidence?.find((snippet) => snippet.trim());

    if (!evidence) {
      return [];
    }

    return [`- ${labelAlertSignal(signal)}: ${compactTelegramLine(evidence)}`];
  });

  return Array.from(new Set(lines)).slice(0, 4);
}

function labelAlertSignal(signal: TelegramAlertEvidence) {
  if (signal.label?.trim()) {
    return sentenceCaseLabel(signal.label.trim());
  }

  return sentenceCaseLabel((signal.type ?? "Evidence")
    .split("_")
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" "));
}

function sentenceCaseLabel(label: string) {
  return `${label[0]?.toUpperCase() ?? ""}${label.slice(1).toLowerCase()}`;
}

function compactTelegramLine(text: string) {
  const compacted = text.replace(/\s+/g, " ").trim();

  if (compacted.length <= 220) {
    return compacted;
  }

  return `${compacted.slice(0, 217).trimEnd()}...`;
}

function formatDecision(decision: string) {
  return decision
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ""}${part.slice(1)}`)
    .join(" ");
}
