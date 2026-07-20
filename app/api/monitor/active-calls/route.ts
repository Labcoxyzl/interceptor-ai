import { listMonitorCalls } from "@/app/api/_lib/live-monitor-store";
import {
  privateMonitorResponse,
  requireMonitorAccess,
} from "@/app/api/_lib/monitor-auth";
import { fail, ok } from "@/app/api/_lib/responses";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const authFailure = requireMonitorAccess(request);

  if (authFailure) {
    return authFailure;
  }

  try {
    const calls = await listMonitorCalls();

    return privateMonitorResponse(ok({ calls }));
  } catch {
    return privateMonitorResponse(
      fail(
        "LIVE_MONITOR_STORE_ERROR",
        "Active call sessions could not be loaded.",
        500,
      ),
    );
  }
}
