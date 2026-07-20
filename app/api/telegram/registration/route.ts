import { fail, ok, readJsonBody, validationFailure } from "@/app/api/_lib/responses";
import { getTelegramRegistration } from "@/app/api/_lib/telegram-store";
import {
  maskProtectedNumber,
  telegramUpdateSchema,
  verifyTelegramUpdateAccess,
  verifyTelegramWebhookSecret,
} from "@/integrations/telegram";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const secret = verifyTelegramWebhookSecret(request.headers);

  if (!secret.valid) {
    const reason = secret.reason ?? "TELEGRAM_WEBHOOK_SECRET_MISMATCH";

    return fail(
      reason,
      "Telegram registration status authentication failed.",
      reason === "TELEGRAM_WEBHOOK_SECRET_NOT_CONFIGURED" ? 503 : 401,
    );
  }

  try {
    const body = await readJsonBody(request);
    const update = telegramUpdateSchema.parse(body);
    const access = verifyTelegramUpdateAccess(update);

    if (!access.valid) {
      return fail(
        access.reason,
        access.status === 503
          ? "Telegram caregiver access is not configured."
          : "This Telegram chat is not authorized for caregiver access.",
        access.status,
      );
    }

    const chatId = update.message?.chat.id;

    if (chatId === undefined) {
      return ok({ configured: false });
    }

    const registration = await getTelegramRegistration(String(chatId));

    if (!registration) {
      return ok({
        configured: false,
        chatId: String(chatId),
      });
    }

    return ok({
      configured: true,
      chatId: registration.chatId,
      protectedNumberMasked: maskProtectedNumber(registration.protectedNumber),
      updatedAt: registration.updatedAt,
    });
  } catch (error) {
    return validationFailure(error);
  }
}
