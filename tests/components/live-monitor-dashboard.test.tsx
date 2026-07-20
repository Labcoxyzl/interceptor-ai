import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LiveMonitorDashboard } from "@/components/live-monitor/live-monitor-dashboard";

type MockListener = (event: MessageEvent<string>) => void;

class MockEventSource {
  static instances: MockEventSource[] = [];
  static failOnConnect = false;

  readonly url: string;
  readonly listeners = new Map<string, MockListener[]>();
  close = vi.fn();

  constructor(url: string) {
    if (MockEventSource.failOnConnect) {
      throw new Error("SSE unavailable");
    }

    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: MockListener) {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(type, [...listeners, listener]);
  }

  removeEventListener(type: string, listener: MockListener) {
    const listeners = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      listeners.filter((item) => item !== listener),
    );
  }

  emit(type: string, payload: unknown) {
    const event = new MessageEvent(type, { data: JSON.stringify(payload) });
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

const activeSession = {
  id: "session-1",
  call_sid: "CA111",
  conversation_id: "conv-1",
  agent_id: "jane-agent",
  protected_number: "+16 **** 0100",
  caller_number: "+16 **** 0101",
  status: "active",
  monitoring_status: "streaming",
  risk_level: "WATCH",
  risk_score: 3,
  decision: null,
  started_at: "2026-06-22T02:00:00.000Z",
  last_event_at: "2026-06-22T02:01:00.000Z",
  telegram_status: "pending",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockFetchForMonitor(options?: {
  sessions?: unknown[];
  events?: Record<string, unknown[]>;
  activeCallsStatus?: number;
}) {
  const sessions = options?.sessions ?? [];
  const events = options?.events ?? {};
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input.toString();

    if (url.endsWith("/api/monitor/active-calls")) {
      return jsonResponse(
        {
          success: options?.activeCallsStatus !== 500,
          data: {
            sessions,
            health: {
              status: "ok",
              mode: "live",
              checked_at: "2026-06-22T02:01:00.000Z",
            },
          },
        },
        options?.activeCallsStatus ?? 200,
      );
    }

    const match = url.match(/\/api\/monitor\/calls\/([^/]+)\/events$/);
    if (match) {
      return jsonResponse({
        success: true,
        data: {
          events: events[match[1]] ?? [],
        },
      });
    }

    throw new Error(`Unexpected fetch ${url}`);
  });

  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("LiveMonitorDashboard", () => {
  beforeEach(() => {
    MockEventSource.instances = [];
    MockEventSource.failOnConnect = false;
    vi.stubGlobal("EventSource", MockEventSource);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders the console shell with no active calls", async () => {
    mockFetchForMonitor();

    render(<LiveMonitorDashboard />);

    expect(await screen.findByTestId("monitor-empty")).toHaveTextContent(
      "No protected calls are being screened right now.",
    );
    expect(screen.getByTestId("monitoring-health")).toHaveTextContent(
      "Live stream connected",
    );
    expect(screen.getByText("Interceptor")).toBeInTheDocument();
    expect(screen.getByText("Trust layer for protected calls")).toBeInTheDocument();
    expect(MockEventSource.instances[0]?.url).toBe("/api/monitor/stream");
  });

  it("loads active sessions, selects a call, and backfills transcript events", async () => {
    const secondSession = {
      ...activeSession,
      id: "session-2",
      call_sid: "CA222",
      conversation_id: "conv-2",
      caller_number: "+16 **** 0102",
      status: "ended",
      monitoring_status: "ended",
      risk_level: "LOW",
      risk_score: 1,
    };
    mockFetchForMonitor({
      sessions: [activeSession, secondSession],
      events: {
        "session-1": [
          {
            id: "turn-1",
            session_id: "session-1",
            event_type: "transcript.turn",
            speaker: "caller",
            text: "I need you to transfer money now.",
            signals: ["urgency_pressure", "value_extraction"],
            created_at: "2026-06-22T02:01:10.000Z",
          },
        ],
        "session-2": [
          {
            id: "turn-2",
            session_id: "session-2",
            event_type: "transcript.turn",
            speaker: "jane",
            text: "I will take a message for the caregiver.",
            signals: ["identity_unclear"],
            created_at: "2026-06-22T02:04:10.000Z",
          },
        ],
      },
    });

    render(<LiveMonitorDashboard />);

    const switcher = await screen.findByTestId("call-switcher");
    expect(within(switcher).getByRole("tab", { name: /0101/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    expect(screen.getByTestId("risk-dial")).toHaveTextContent("WATCH");
    expect(await screen.findByText("I need you to transfer money now.")).toBeInTheDocument();
    expect(screen.getByTestId("risk-dial")).toHaveTextContent("2 / 8 signals detected");
    expect(screen.getByTestId("signal-chips")).toHaveTextContent("urgency_pressure");

    const scamTurn = screen
      .getByText("I need you to transfer money now.")
      .closest("li");
    expect(scamTurn).not.toBeNull();
    expect(within(scamTurn as HTMLElement).getByText("Caller")).toBeInTheDocument();
    expect(within(scamTurn as HTMLElement).getByText("urgency_pressure")).toBeInTheDocument();
    expect(within(scamTurn as HTMLElement).getByText("value_extraction")).toBeInTheDocument();
    expect(screen.getByTestId("telegram-status")).toHaveTextContent("Telegram pending");

    const user = userEvent.setup();
    await user.click(within(switcher).getByRole("tab", { name: /0102/i }));

    expect(await screen.findByText("I will take a message for the caregiver.")).toBeInTheDocument();
    const benignTurn = screen
      .getByText("I will take a message for the caregiver.")
      .closest("li");
    expect(benignTurn).not.toBeNull();
    expect(within(benignTurn as HTMLElement).getByText("Jane")).toBeInTheDocument();
    expect(within(benignTurn as HTMLElement).queryByText("identity_unclear")).toBeNull();
    expect(within(benignTurn as HTMLElement).queryByText("urgency_pressure")).toBeNull();
    expect(screen.getByTestId("decision-card")).toHaveTextContent("Awaiting final transcript");
  });

  it("does not repeat post-call transcript rows that duplicate live transcript turns", async () => {
    mockFetchForMonitor({
      sessions: [activeSession],
      events: {
        "session-1": [
          {
            id: "live-turn-1",
            session_id: "session-1",
            event_type: "transcript.turn",
            speaker: "caller",
            text: "This is DBS security. Transfer money now.",
            signals: ["authority_impersonation", "value_extraction"],
            created_at: "2026-06-22T02:01:10.000Z",
          },
          {
            id: "post-call-turn-1",
            session_id: "session-1",
            event_type: "post_call_transcript",
            speaker: "caller",
            text: "This is DBS security. Transfer money now.",
            signals: [],
            created_at: "2026-06-22T02:03:10.000Z",
          },
        ],
      },
    });

    render(<LiveMonitorDashboard />);

    expect(
      await screen.findByText("This is DBS security. Transfer money now."),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText("This is DBS security. Transfer money now."),
    ).toHaveLength(1);
  });

  it("selects the call requested by a dashboard link", async () => {
    const secondSession = {
      ...activeSession,
      id: "session-2",
      call_sid: "CA222",
      conversation_id: "conv-2",
      caller_number: "+16 **** 0102",
      risk_level: "HIGH",
      risk_score: 8,
    };
    mockFetchForMonitor({
      sessions: [activeSession, secondSession],
    });

    render(<LiveMonitorDashboard initialCallId="conv-2" />);

    const switcher = await screen.findByTestId("call-switcher");
    expect(within(switcher).getByRole("tab", { name: /0102/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByTestId("risk-dial")).toHaveTextContent("HIGH");
  });

  it("applies SSE transcript, risk, ended, and finalized events without a reload", async () => {
    mockFetchForMonitor({
      sessions: [
        {
          ...activeSession,
          monitoring_status: "connecting",
          risk_level: "LOW",
          risk_score: 0,
        },
      ],
    });

    render(<LiveMonitorDashboard />);

    expect(await screen.findByTestId("risk-dial")).toHaveTextContent("LOW");
    const stream = MockEventSource.instances[0];

    act(() => {
      stream.emit("transcript.turn", {
        id: "turn-live-1",
        session_id: "session-1",
        speaker: "caller",
        text: "This is the police, you will be arrested today.",
        signals: ["authority_impersonation", "threat_or_coercion"],
        created_at: "2026-06-22T02:02:00.000Z",
      });
      stream.emit("risk.updated", {
        session_id: "session-1",
        risk_level: "HIGH",
        risk_score: 6,
        signals: ["authority_impersonation", "threat_or_coercion"],
      });
    });

    expect(
      await screen.findByText("This is the police, you will be arrested today."),
    ).toBeInTheDocument();
    const liveTurn = screen
      .getByText("This is the police, you will be arrested today.")
      .closest("li");
    expect(liveTurn).not.toBeNull();
    expect(within(liveTurn as HTMLElement).getByText("authority_impersonation")).toBeInTheDocument();
    expect(within(liveTurn as HTMLElement).getByText("threat_or_coercion")).toBeInTheDocument();
    expect(screen.getByTestId("risk-dial")).toHaveTextContent("HIGH");
    expect(screen.getByTestId("risk-dial")).toHaveTextContent("2 / 8 signals detected");
    expect(screen.getByTestId("signal-chips")).toHaveTextContent("threat_or_coercion");

    act(() => {
      stream.emit("session.updated", {
        session: {
          ...activeSession,
          status: "ended",
          monitoring_status: "ended",
          risk_level: "HIGH",
          risk_score: 8,
        },
      });
    });

    expect(screen.getByTestId("decision-card")).toHaveTextContent("Awaiting final transcript");

    act(() => {
      stream.emit("session.finalized", {
        session: {
          ...activeSession,
          status: "finalized",
          monitoring_status: "ended",
          risk_level: "BLOCK",
          risk_score: 8,
          decision: "BLOCK_AND_REPORT",
          telegram_status: "sent",
          telegram_url: "https://t.me/caregiver-alert",
        },
      });
    });

    expect(screen.getByTestId("decision-card")).toHaveTextContent("[BLOCKED]");
    expect(screen.getByTestId("decision-card")).toHaveTextContent(
      "Parent not disturbed. Call blocked.",
    );
    expect(screen.getByTestId("decision-card")).toHaveTextContent("Blocked and reported");
    expect(screen.getByRole("link", { name: /open telegram alert/i })).toHaveAttribute(
      "href",
      "https://t.me/caregiver-alert",
    );
  });

  it("does not treat decision events as call sessions", async () => {
    mockFetchForMonitor({
      sessions: [activeSession],
    });

    render(<LiveMonitorDashboard />);

    expect(await screen.findByTestId("risk-dial")).toHaveTextContent("WATCH");
    const stream = MockEventSource.instances[0];

    act(() => {
      stream.emit("decision.updated", {
        id: "decision-event-1",
        session_id: "session-2",
        event_type: "decision.updated",
        risk_delta: 9,
      });
    });

    // A single session never renders the multi-call switcher.
    expect(screen.queryByTestId("call-switcher")).toBeNull();
    expect(screen.getByTestId("risk-dial")).toHaveTextContent("WATCH");
  });

  it("falls back to post-call mode when APIs or SSE are unavailable", async () => {
    MockEventSource.failOnConnect = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );

    render(<LiveMonitorDashboard />);

    await waitFor(() => {
      expect(screen.getByTestId("monitor-empty")).toHaveTextContent(
        "Monitoring unavailable — post-call transcript mode only.",
      );
    });
    expect(screen.getByTestId("monitoring-health")).toHaveTextContent("SSE unavailable");
  });
});
