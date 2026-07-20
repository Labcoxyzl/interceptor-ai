import { ReasoningLogViewer } from "@/components/live-monitor/reasoning-log-viewer";
import { requireMonitorPageAccess } from "@/app/monitor/_lib/require-monitor-page-access";

export const dynamic = "force-dynamic";

export default async function ReasoningLogPage({
  searchParams,
}: {
  searchParams: Promise<{ sessionId?: string }>;
}) {
  const params = await searchParams;
  const nextPath = params.sessionId
    ? `/monitor/reasoning?sessionId=${encodeURIComponent(params.sessionId)}`
    : "/monitor/reasoning";

  await requireMonitorPageAccess(nextPath);

  return <ReasoningLogViewer sessionId={params.sessionId ?? null} />;
}
