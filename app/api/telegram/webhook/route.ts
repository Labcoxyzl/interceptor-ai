import { fail, readJsonBody, validationFailure } from "@/app/api/_lib/responses";
import {
  handleTelegramSetupUpdate,
  verifyTelegramUpdateAccess,
  verifyTelegramWebhookSecret,
} from "@/integrations/telegram";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const secret = verifyTelegramWebhookSecret(request.headers);

  if (!secret.valid) {
    const reason = secret.reason ?? "TELEGRAM_WEBHOOK_SECRET_MISMATCH";

    return fail(
      reason,
      "Telegram webhook authentication failed.",
      reason === "TELEGRAM_WEBHOOK_SECRET_NOT_CONFIGURED" ? 503 : 401,
    );
  }

  try {
    const body = await readJsonBody(request);
    const access = verifyTelegramUpdateAccess(body);

    if (!access.valid) {
      return fail(
        access.reason,
        access.status === 503
          ? "Telegram caregiver access is not configured."
          : "This Telegram chat is not authorized for caregiver access.",
        access.status,
      );
    }

    const reply = await handleTelegramSetupUpdate(body);

    return Response.json(reply ?? { ok: true });
  } catch (error) {
    return validationFailure(error);
  }
}
