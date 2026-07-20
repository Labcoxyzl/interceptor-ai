import { z } from "zod";

import { listMonitorEvents } from "@/app/api/_lib/live-monitor-store";
import {
  privateMonitorResponse,
  requireMonitorAccess,
} from "@/app/api/_lib/monitor-auth";
import { fail, ok, validationFailure } from "@/app/api/_lib/responses";

export const runtime = "nodejs";

const paramsSchema = z.object({
  sessionId: z.string().trim().min(1).max(160),
});

type RouteContext = {
  params: { sessionId: string } | Promise<{ sessionId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const authFailure = requireMonitorAccess(request);

  if (authFailure) {
    return authFailure;
  }

  try {
    const params = paramsSchema.parse(await context.params);
    const events = await listMonitorEvents(params.sessionId);

    return privateMonitorResponse(ok({ events }));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Failed to list")) {
      return privateMonitorResponse(
        fail(
          "LIVE_MONITOR_STORE_ERROR",
          "Live call events could not be loaded.",
          500,
        ),
      );
    }

    return privateMonitorResponse(validationFailure(error));
  }
}
