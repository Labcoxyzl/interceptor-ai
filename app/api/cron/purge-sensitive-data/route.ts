import { purgeExpiredSensitiveData } from "@/app/api/_lib/retention-store";
import { fail, ok } from "@/app/api/_lib/responses";

export const runtime = "nodejs";
export const maxDuration = 60;

const DAY_MS = 24 * 60 * 60 * 1_000;

export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET?.trim();

  if (!cronSecret) {
    return fail(
      "RETENTION_CRON_NOT_CONFIGURED",
      "Sensitive-data retention is not configured.",
      503,
    );
  }

  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return fail("CRON_UNAUTHORIZED", "Cron authentication failed.", 401);
  }

  const retentionDays = readRetentionDays();
  const cutoff = new Date(Date.now() - retentionDays * DAY_MS);

  try {
    await purgeExpiredSensitiveData(cutoff);
    const response = ok({ retentionDays, cutoff: cutoff.toISOString() });
    response.headers.set("cache-control", "private, no-store");

    return response;
  } catch {
    return fail(
      "RETENTION_PURGE_FAILED",
      "Expired sensitive data could not be purged.",
      500,
    );
  }
}

function readRetentionDays() {
  const parsed = Number(process.env.SENSITIVE_DATA_RETENTION_DAYS);

  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 365 ? parsed : 30;
}
