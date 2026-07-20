import {
  listMonitorCalls,
  listRecentMonitorEvents,
  type MonitorEvent,
} from "@/app/api/_lib/live-monitor-store";
import { requireMonitorAccess } from "@/app/api/_lib/monitor-auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const authFailure = requireMonitorAccess(request);

  if (authFailure) {
    return authFailure;
  }

  const encoder = new TextEncoder();
  let interval: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const sentEventIds = new Set<string>();
      const send = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };
      const publishSnapshot = async () => {
        const [calls, events] = await Promise.all([
          listMonitorCalls(),
          listRecentMonitorEvents(),
        ]);

        send("session.snapshot", { calls });

        for (const event of events) {
          if (sentEventIds.has(event.id)) {
            continue;
          }

          sentEventIds.add(event.id);
          send(eventNameForMonitorEvent(event), event);
        }
      };

      try {
        await publishSnapshot();
        interval = setInterval(() => {
          void publishSnapshot().catch(() => {
            send("monitor.error", {
              code: "LIVE_MONITOR_STREAM_ERROR",
              message: "Monitor stream is temporarily unavailable.",
            });
          });
        }, 2_000);
        request.signal.addEventListener("abort", () => {
          if (interval) {
            clearInterval(interval);
          }

          controller.close();
        });
      } catch {
        send("monitor.error", {
          code: "LIVE_MONITOR_STREAM_ERROR",
          message: "Monitor stream is temporarily unavailable.",
        });
      }
    },
    cancel() {
      if (interval) {
        clearInterval(interval);
      }
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "private, no-store, no-transform",
      connection: "keep-alive",
      vary: "cookie, authorization",
    },
  });
}

function eventNameForMonitorEvent(event: MonitorEvent) {
  if (event.eventType === "risk.updated" || event.eventType === "risk_updated") {
    return "risk.updated";
  }

  if (
    event.eventType === "decision.updated" ||
    event.eventType === "decision_updated"
  ) {
    return "decision.updated";
  }

  if (
    event.eventType === "session.finalized" ||
    event.eventType === "session_finalized"
  ) {
    return "session.finalized";
  }

  return "transcript.turn";
}
