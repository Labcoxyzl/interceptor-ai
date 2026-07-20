import { MonitorLoginForm } from "@/components/live-monitor/monitor-login-form";

export const dynamic = "force-dynamic";

export default async function MonitorLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;

  return <MonitorLoginForm nextPath={safeNextPath(next)} />;
}

function safeNextPath(next: string | undefined) {
  return next?.startsWith("/monitor") && !next.startsWith("//")
    ? next
    : "/monitor";
}
