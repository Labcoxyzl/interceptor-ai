import { LiveMonitorDashboard } from "@/components/live-monitor/live-monitor-dashboard";
import { requireMonitorPageAccess } from "@/app/monitor/_lib/require-monitor-page-access";

export default async function MonitorPage({
  searchParams,
}: {
  searchParams: Promise<{ callId?: string }>;
}) {
  const params = await searchParams;
  const nextPath = params.callId
    ? `/monitor?callId=${encodeURIComponent(params.callId)}`
    : "/monitor";

  await requireMonitorPageAccess(nextPath);

  return <LiveMonitorDashboard initialCallId={params.callId} />;
}
