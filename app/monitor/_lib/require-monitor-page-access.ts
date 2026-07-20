import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  MONITOR_SESSION_COOKIE,
  verifyMonitorBrowserSession,
} from "@/app/api/_lib/monitor-auth";

export async function requireMonitorPageAccess(nextPath: string) {
  const cookieStore = await cookies();
  const session = cookieStore.get(MONITOR_SESSION_COOKIE)?.value;

  if (verifyMonitorBrowserSession(session)) {
    return;
  }

  const safeNextPath =
    nextPath.startsWith("/monitor") && !nextPath.startsWith("//")
      ? nextPath
      : "/monitor";

  redirect(`/monitor/login?next=${encodeURIComponent(safeNextPath)}`);
}
