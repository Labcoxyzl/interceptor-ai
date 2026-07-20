import {
  listReasoningEvents,
  type ReasoningLogEntry,
} from "@/app/api/_lib/reasoning-log-store";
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

  const url = new URL(request.url);
  const sessionId = url.searchParams.get("sessionId")?.trim() || null;
  const limit = clampLimit(url.searchParams.get("limit"));
  const streaming = url.searchParams.get("stream") === "1";

  if (!streaming) {
    try {
      const entries = await listReasoningEvents({ sessionId, limit });

      return privateMonitorResponse(ok({ entries }));
    } catch {
      return privateMonitorResponse(
        fail(
          "LIVE_MONITOR_STORE_ERROR",
          "Reasoning log could not be loaded.",
          500,
        ),
      );
    }
  }

  const encoder = new TextEncoder();
  let interval: ReturnType<typeof setInterval> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const sentIds = new Set<string>();
      const send = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };
      const publish = async () => {
        const entries = await listReasoningEvents({ sessionId, limit });

        // Oldest -> newest so the client can append in order.
        for (const entry of [...entries].reverse()) {
          if (sentIds.has(entry.id)) {
            continue;
          }

          sentIds.add(entry.id);
          send(eventNameFor(entry), entry);
        }
      };

      try {
        await publish();
        interval = setInterval(() => {
          void publish().catch(() => {
            send("monitor.error", {
              code: "LIVE_MONITOR_STREAM_ERROR",
              message: "Reasoning stream is temporarily unavailable.",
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
          message: "Reasoning stream is temporarily unavailable.",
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

function eventNameFor(entry: ReasoningLogEntry) {
  if (entry.eventType === "risk.updated") {
    return "risk.updated";
  }

  if (entry.eventType === "decision.updated") {
    return "decision.updated";
  }

  return "transcript.turn";
}

function clampLimit(raw: string | null) {
  const parsed = Number(raw);

  if (!Number.isFinite(parsed)) {
    return 200;
  }

  return Math.max(1, Math.min(500, Math.trunc(parsed)));
}
