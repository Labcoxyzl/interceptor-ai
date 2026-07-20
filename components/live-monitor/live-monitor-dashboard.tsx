"use client";

import { useEffect, useMemo, useState } from "react";
import { motion } from "motion/react";

type RawSession = Record<string, unknown>;
type RawEvent = Record<string, unknown>;

type MonitorSession = {
  id: string;
  callSid: string | null;
  conversationId: string | null;
  agentId: string | null;
  protectedNumberMasked: string;
  callerNumberMasked: string;
  status: string;
  monitoringStatus: string;
  riskLevel: string;
  riskScore: number;
  decision: string | null;
  startedAt: string | null;
  endedAt: string | null;
  lastEventAt: string | null;
  telegramStatus: string | null;
  telegramUrl: string | null;
};

type MonitorEvent = {
  id: string;
  sessionId: string;
  eventType: string;
  speaker: string | null;
  text: string | null;
  signals: string[];
  createdAt: string | null;
};

type Health = {
  title: string;
  detail: string;
  mode: "live" | "fallback";
};

const RISK_SIGNAL_MAX = 8;

const DECISION_LABEL: Record<string, string> = {
  CONNECT_PARENT: "CONNECTED",
  TAKE_MESSAGE: "MESSAGE TAKEN",
  PASS_WITH_FLAG: "FLAGGED",
  BLOCK_AND_REPORT: "BLOCKED",
};

const PARENT_OUTCOME: Record<string, string> = {
  CONNECT_PARENT: "Caller connected to the protected line.",
  TAKE_MESSAGE: "Message saved for caregiver review.",
  PASS_WITH_FLAG: "Call passed with a warning.",
  BLOCK_AND_REPORT: "Parent not disturbed. Call blocked.",
};

const initialHealth: Health = {
  title: "Connecting",
  detail: "Opening monitor stream",
  mode: "live",
};

export function LiveMonitorDashboard({
  initialCallId,
}: {
  initialCallId?: string;
}) {
  const [sessions, setSessions] = useState<MonitorSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [eventsBySession, setEventsBySession] = useState<Record<string, MonitorEvent[]>>(
    {},
  );
  const [health, setHealth] = useState<Health>(initialHealth);

  const selectedSession = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [selectedId, sessions],
  );
  const selectedEvents = useMemo(
    () => (selectedId ? eventsBySession[selectedId] ?? [] : []),
    [eventsBySession, selectedId],
  );
  const selectedSignals = useMemo(
    () => uniqueSignals(selectedEvents),
    [selectedEvents],
  );

  useEffect(() => {
    let cancelled = false;

    fetch("/api/monitor/active-calls")
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("active calls unavailable");
        }

        return (await response.json()) as {
          data?: { calls?: RawSession[]; sessions?: RawSession[] };
        };
      })
      .then((payload) => {
        if (cancelled) {
          return;
        }

        const nextSessions = normalizeSessions(
          payload.data?.calls ?? payload.data?.sessions ?? [],
        );

        setSessions(nextSessions);
        setSelectedId(
          (current) =>
            current ?? preferredSessionId(nextSessions, initialCallId) ?? null,
        );
        setHealth({
          title: "Live stream connected",
          detail: "Listening for active call updates",
          mode: "live",
        });
      })
      .catch(() => {
        if (cancelled) {
          return;
        }

        setHealth({
          title: "SSE unavailable",
          detail: "Provider stream unavailable",
          mode: "fallback",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [initialCallId]);

  useEffect(() => {
    if (!selectedId || eventsBySession[selectedId]) {
      return undefined;
    }

    let cancelled = false;

    fetch(`/api/monitor/calls/${selectedId}/events`)
      .then(async (response) => {
        if (!response.ok) {
          throw new Error("events unavailable");
        }

        return (await response.json()) as {
          data?: { events?: RawEvent[] };
        };
      })
      .then((payload) => {
        if (cancelled) {
          return;
        }

        const nextEvents = normalizeEvents(payload.data?.events ?? []);

        setEventsBySession((current) => ({
          ...current,
          [selectedId]: nextEvents,
        }));
      })
      .catch(() => {
        if (cancelled) {
          return;
        }

        setHealth((current) => ({
          title: current.mode === "fallback" ? current.title : "Backfill unavailable",
          detail: "Waiting for live or post-call transcript",
          mode: current.mode,
        }));
      });

    return () => {
      cancelled = true;
    };
  }, [eventsBySession, selectedId]);

  useEffect(() => {
    let source: EventSource | null = null;

    try {
      source = new EventSource("/api/monitor/stream");
    } catch {
      queueMicrotask(() => {
        setHealth({
          title: "SSE unavailable",
          detail: "Provider stream unavailable",
          mode: "fallback",
        });
      });
      return undefined;
    }

    const onSnapshot = (event: MessageEvent<string>) => {
      const data = parseEventData(event.data);
      const nextSessions = normalizeSessions(
        arrayFrom(data, "calls") ?? arrayFrom(data, "sessions") ?? [],
      );

      setSessions(nextSessions);
      setSelectedId(
        (current) =>
          current ?? preferredSessionId(nextSessions, initialCallId) ?? null,
      );
      setHealth({
        title: "Live stream connected",
        detail: "Receiving monitor snapshots",
        mode: "live",
      });
    };
    const onSession = (event: MessageEvent<string>) => {
      const data = parseEventData(event.data);
      const session = normalizeSession(recordFrom(data, "session") ?? data);

      if (!session) {
        return;
      }

      setSessions((current) => upsertSession(current, session));
      setSelectedId((current) => current ?? session.id);
    };
    const onTranscript = (event: MessageEvent<string>) => {
      const data = parseEventData(event.data);
      const nextEvent = normalizeEvent(data);

      if (!nextEvent) {
        return;
      }

      setEventsBySession((current) => ({
        ...current,
        [nextEvent.sessionId]: upsertEvent(current[nextEvent.sessionId] ?? [], nextEvent),
      }));
    };
    const onRisk = (event: MessageEvent<string>) => {
      const data = parseEventData(event.data);
      const sessionId = stringFrom(data, "sessionId") ?? stringFrom(data, "session_id");

      if (!sessionId) {
        return;
      }

      setSessions((current) =>
        current.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                riskLevel:
                  stringFrom(data, "riskLevel") ??
                  stringFrom(data, "risk_level") ??
                  session.riskLevel,
                riskScore:
                  numberFrom(data, "riskScore") ??
                  numberFrom(data, "risk_score") ??
                  session.riskScore,
              }
            : session,
        ),
      );
      setEventsBySession((current) => {
        const signals = signalsFrom(data);

        if (signals.length === 0) {
          return current;
        }

        const riskEvent: MonitorEvent = {
          id: `risk-${sessionId}-${Date.now()}`,
          sessionId,
          eventType: "risk.updated",
          speaker: null,
          text: null,
          signals,
          createdAt: new Date().toISOString(),
        };

        return {
          ...current,
          [sessionId]: upsertEvent(current[sessionId] ?? [], riskEvent),
        };
      });
    };
    const onError = () => {
      setHealth({
        title: "SSE unavailable",
        detail: "Provider stream unavailable",
        mode: "fallback",
      });
    };

    source.addEventListener("session.snapshot", onSnapshot);
    source.addEventListener("session.created", onSession);
    source.addEventListener("session.updated", onSession);
    source.addEventListener("session.finalized", onSession);
    source.addEventListener("transcript.turn", onTranscript);
    source.addEventListener("risk.updated", onRisk);
    source.addEventListener("monitor.error", onError);

    return () => {
      source?.close();
    };
  }, [initialCallId]);

  const transcriptTurns = dedupeTranscriptTurns(
    selectedEvents.filter((event) => event.text),
  );
  const emptyCopy =
    health.mode === "fallback"
      ? "Monitoring unavailable — post-call transcript mode only."
      : sessions.length === 0
        ? "No protected calls are being screened right now."
        : "Select a call to view live screening.";

  return (
    <main className="monitor-page">
      <section className="console" data-testid="caregiver-dashboard" aria-label="Live monitor">
        <ConsoleHeader session={selectedSession} health={health} />

        {sessions.length > 1 ? (
          <CallSwitcher
            sessions={sessions}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        ) : null}

        {selectedSession ? (
          <>
            <Verdict session={selectedSession} signalCount={selectedSignals.length} />
            <Signals signals={selectedSignals} />
            <LiveTranscript turns={transcriptTurns} startedAt={selectedSession.startedAt} />
            <TelegramNote session={selectedSession} />
          </>
        ) : (
          <p className="empty-copy" data-testid="monitor-empty">
            {emptyCopy}
          </p>
        )}
      </section>
    </main>
  );
}

function ConsoleHeader({
  session,
  health,
}: {
  session: MonitorSession | null;
  health: Health;
}) {
  return (
    <header className="console__header" data-testid="family-header">
      <div className="console__brand">
        <span className="console__mark">Interceptor</span>
        <span className="console__tag">Trust layer for protected calls</span>
        <span
          className="console__status"
          data-mode={health.mode}
          data-testid="monitoring-health"
          title={health.detail}
        >
          {health.title}
        </span>
      </div>
      <div className="console__protected">
        <span>Protecting</span>
        <strong>{session ? session.protectedNumberMasked : "Standby"}</strong>
      </div>
    </header>
  );
}

function CallSwitcher({
  sessions,
  selectedId,
  onSelect,
}: {
  sessions: MonitorSession[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div className="call-switcher" data-testid="call-switcher" role="tablist" aria-label="Active calls">
      {sessions.map((session) => (
        <button
          type="button"
          role="tab"
          key={session.id}
          className="call-switcher__item"
          aria-selected={session.id === selectedId}
          data-risk={toneKey(session.riskLevel)}
          onClick={() => onSelect(session.id)}
        >
          <span>{session.callerNumberMasked}</span>
          <strong>{session.riskLevel}</strong>
        </button>
      ))}
    </div>
  );
}

function Verdict({
  session,
  signalCount,
}: {
  session: MonitorSession;
  signalCount: number;
}) {
  const label = session.decision ? decisionLabel(session.decision) : "PENDING";
  const outcome = parentOutcome(session.decision);

  return (
    <div className="verdict" data-risk={session.riskLevel} data-testid="risk-dial">
      <div className="verdict__risk" aria-label={`Risk ${session.riskLevel}`}>
        <span className="eyebrow">Risk state</span>
        <motion.strong
          key={`${session.riskLevel}-${signalCount}`}
          className="verdict__word"
          initial={{ opacity: 0.5, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, ease: [0.22, 1, 0.36, 1] }}
        >
          {session.riskLevel}
        </motion.strong>
        <div
          className="verdict__meter"
          style={{ "--risk-percent": `${riskPercent(signalCount)}%` } as React.CSSProperties}
        >
          <span />
        </div>
        <span className="verdict__score">
          <b>{signalCount}</b> / {RISK_SIGNAL_MAX} signals detected
        </span>
      </div>
      <div className="verdict__decision" data-testid="decision-card" aria-live="polite">
        <span className="eyebrow">Decision</span>
        <motion.div
          key={label}
          className="decision-stamp"
          initial={{ opacity: 0, scale: 0.92, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.34, ease: [0.34, 1.56, 0.64, 1] }}
        >
          [{label}]
        </motion.div>
        <p data-testid="parent-outcome">{outcome}</p>
        <small>{rationaleFor(session, signalCount)}</small>
        <small className="verdict__status">{statusLine(session)}</small>
      </div>
    </div>
  );
}

function Signals({ signals }: { signals: string[] }) {
  const display = signals.length > 0 ? signals : ["No scam signals detected"];

  return (
    <div className="signals" data-testid="signal-chips">
      <span className="eyebrow">Detected signals</span>
      <div className="signals__row">
        {display.map((signal) => (
          <span className="chip" key={signal}>
            {signal}
          </span>
        ))}
      </div>
    </div>
  );
}

function LiveTranscript({
  turns,
  startedAt,
}: {
  turns: MonitorEvent[];
  startedAt: string | null;
}) {
  return (
    <div className="transcript" data-testid="live-transcript">
      <span className="eyebrow">Live transcript</span>
      {turns.length > 0 ? (
        <div className="transcript__feed">
          <ol>
            {turns.map((turn, index) => (
              <motion.li
                key={turn.id}
                className={`turn turn--${speakerTone(turn.speaker)}`}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  delay: Math.min(index * 0.035, 0.18),
                  duration: 0.24,
                  ease: "easeOut",
                }}
              >
                <div className="turn__meta">
                  <span>{speakerLabel(turn.speaker)}</span>
                  <span>{formatTurnTime(turn.createdAt, startedAt)}</span>
                </div>
                <p>{turn.text}</p>
                {turn.signals.length > 0 ? (
                  <div className="turn__signals" aria-label="Detected signals">
                    {turn.signals.map((signal) => (
                      <span className="chip chip--mini" key={signal}>
                        {signal}
                      </span>
                    ))}
                  </div>
                ) : null}
              </motion.li>
            ))}
          </ol>
        </div>
      ) : (
        <p className="empty-copy">Transcript appears once the protected call is screening.</p>
      )}
    </div>
  );
}

function TelegramNote({ session }: { session: MonitorSession }) {
  return (
    <div className="monitor-telegram" data-testid="telegram-status">
      {session.telegramUrl ? (
        <a href={session.telegramUrl}>Open Telegram alert</a>
      ) : (
        <span>Caregiver alert: Telegram {session.telegramStatus ?? "pending"}</span>
      )}
    </div>
  );
}

function decisionLabel(decision: string) {
  return DECISION_LABEL[decision] ?? humanizeStatus(decision).toUpperCase();
}

function parentOutcome(decision: string | null) {
  if (!decision) {
    return "Awaiting screening decision.";
  }

  return PARENT_OUTCOME[decision] ?? "Screening decision recorded.";
}

function rationaleFor(session: MonitorSession, signalCount: number) {
  if (session.decision === "BLOCK_AND_REPORT" || session.riskLevel === "BLOCK") {
    return signalCount >= 2
      ? "Two or more core scam tactics were detected."
      : "A core scam tactic was detected.";
  }

  if (session.decision === "PASS_WITH_FLAG" || session.riskLevel === "HIGH") {
    return "Elevated risk detected — passed with a warning.";
  }

  if (session.decision === "TAKE_MESSAGE") {
    return "Caller could not verify identity. Message taken instead.";
  }

  if (session.decision === "CONNECT_PARENT" || session.riskLevel === "LOW") {
    return "No scam signals detected. Safe to connect.";
  }

  return "Screening in progress.";
}

function statusLine(session: MonitorSession) {
  if (session.decision === "BLOCK_AND_REPORT") {
    return "Blocked and reported";
  }
  if (session.decision === "TAKE_MESSAGE") {
    return "Message taken";
  }
  if (session.decision === "PASS_WITH_FLAG") {
    return "Passed with a warning";
  }
  if (session.decision === "CONNECT_PARENT") {
    return "Connected to protected line";
  }
  if (session.status === "finalized") {
    return "Final transcript reconciled";
  }
  if (session.status === "ended") {
    return "Awaiting final transcript";
  }
  if (session.monitoringStatus === "unavailable" || session.monitoringStatus === "error") {
    return "Monitoring unavailable";
  }

  return humanizeStatus(session.status);
}

function riskPercent(signalCount: number) {
  return Math.min(100, Math.max(0, (signalCount / RISK_SIGNAL_MAX) * 100));
}

function toneKey(riskLevel: string) {
  if (["HIGH", "BLOCK"].includes(riskLevel)) {
    return "high";
  }
  if (["WATCH", "MEDIUM"].includes(riskLevel)) {
    return "watch";
  }
  return "low";
}

function speakerTone(speaker: string | null) {
  return speaker?.toLowerCase() === "caller" ? "caller" : "jane";
}

function speakerLabel(speaker: string | null) {
  return speaker?.toLowerCase() === "caller" ? "Caller" : "Jane";
}

function formatTurnTime(createdAt: string | null, startedAt: string | null) {
  if (!createdAt) {
    return "--:--";
  }

  const created = Date.parse(createdAt);

  if (Number.isNaN(created)) {
    return "--:--";
  }

  const start = startedAt ? Date.parse(startedAt) : Number.NaN;

  if (!Number.isNaN(start) && created >= start) {
    const totalSeconds = Math.floor((created - start) / 1000);
    const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
    const seconds = String(totalSeconds % 60).padStart(2, "0");

    return `${minutes}:${seconds}`;
  }

  const date = new Date(created);
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");

  return `${hours}:${minutes}`;
}

function normalizeSessions(rows: RawSession[]) {
  return rows.flatMap((row) => {
    const session = normalizeSession(row);

    return session ? [session] : [];
  });
}

function normalizeSession(row: unknown): MonitorSession | null {
  if (!isRecord(row)) {
    return null;
  }

  const id = stringFrom(row, "id");

  if (!id) {
    return null;
  }

  return {
    id,
    callSid: stringFrom(row, "callSid") ?? stringFrom(row, "call_sid"),
    conversationId:
      stringFrom(row, "conversationId") ?? stringFrom(row, "conversation_id"),
    agentId: stringFrom(row, "agentId") ?? stringFrom(row, "agent_id"),
    protectedNumberMasked:
      stringFrom(row, "protectedNumberMasked") ??
      stringFrom(row, "protected_number") ??
      "Unknown",
    callerNumberMasked:
      stringFrom(row, "callerNumberMasked") ??
      stringFrom(row, "caller_number") ??
      "Unknown",
    status: stringFrom(row, "status") ?? "starting",
    monitoringStatus:
      stringFrom(row, "monitoringStatus") ??
      stringFrom(row, "monitoring_status") ??
      "pending_conversation_id",
    riskLevel:
      stringFrom(row, "riskLevel") ?? stringFrom(row, "risk_level") ?? "LOW",
    riskScore:
      numberFrom(row, "riskScore") ?? numberFrom(row, "risk_score") ?? 0,
    decision: stringFrom(row, "decision"),
    startedAt: stringFrom(row, "startedAt") ?? stringFrom(row, "started_at"),
    endedAt: stringFrom(row, "endedAt") ?? stringFrom(row, "ended_at"),
    lastEventAt: stringFrom(row, "lastEventAt") ?? stringFrom(row, "last_event_at"),
    telegramStatus:
      stringFrom(row, "telegramStatus") ?? stringFrom(row, "telegram_status"),
    telegramUrl: stringFrom(row, "telegramUrl") ?? stringFrom(row, "telegram_url"),
  };
}

function normalizeEvents(rows: RawEvent[]) {
  return rows.flatMap((row) => {
    const event = normalizeEvent(row);

    return event ? [event] : [];
  });
}

function normalizeEvent(row: unknown): MonitorEvent | null {
  if (!isRecord(row)) {
    return null;
  }

  const id = stringFrom(row, "id") ?? `event-${Date.now()}`;
  const sessionId = stringFrom(row, "sessionId") ?? stringFrom(row, "session_id");
  const eventType =
    stringFrom(row, "eventType") ?? stringFrom(row, "event_type") ?? "event";
  const speaker = stringFrom(row, "speaker");

  if (!sessionId) {
    return null;
  }

  return {
    id,
    sessionId,
    eventType,
    speaker,
    text: stringFrom(row, "text"),
    signals: signalsForEvent(row, eventType, speaker),
    createdAt: stringFrom(row, "createdAt") ?? stringFrom(row, "created_at"),
  };
}

function upsertSession(
  sessions: MonitorSession[],
  nextSession: MonitorSession,
) {
  const exists = sessions.some((session) => session.id === nextSession.id);

  return exists
    ? sessions.map((session) => (session.id === nextSession.id ? nextSession : session))
    : [nextSession, ...sessions];
}

function preferredSessionId(sessions: MonitorSession[], callId?: string) {
  const requested = callId?.trim();

  if (!requested) {
    return sessions[0]?.id ?? null;
  }

  const requestedSession = sessions.find(
    (session) =>
      session.id === requested ||
      session.callSid === requested ||
      session.conversationId === requested,
  );

  return requestedSession?.id ?? sessions[0]?.id ?? null;
}

function upsertEvent(events: MonitorEvent[], nextEvent: MonitorEvent) {
  const exists = events.some((event) => event.id === nextEvent.id);
  const nextEvents = exists
    ? events.map((event) => (event.id === nextEvent.id ? nextEvent : event))
    : [...events, nextEvent];

  return [...nextEvents].sort((left, right) =>
    (left.createdAt ?? "").localeCompare(right.createdAt ?? ""),
  );
}

function uniqueSignals(events: MonitorEvent[]) {
  return Array.from(new Set(events.flatMap((event) => event.signals))).filter(Boolean);
}

function dedupeTranscriptTurns(events: MonitorEvent[]) {
  const liveTurnKeys = new Set<string>();
  const displayedKeys = new Map<string, number>();

  for (const event of events) {
    if (event.eventType === "transcript.turn") {
      liveTurnKeys.add(transcriptDedupeKey(event));
    }
  }

  return events.filter((event) => {
    const key = transcriptDedupeKey(event);

    if (!key) {
      return true;
    }

    if (event.eventType === "post_call_transcript" && liveTurnKeys.has(key)) {
      return false;
    }

    const createdAt = event.createdAt ? Date.parse(event.createdAt) : Number.NaN;
    const previousCreatedAt = displayedKeys.get(key);
    const duplicateWindowMs = 30_000;

    if (
      Number.isFinite(createdAt) &&
      previousCreatedAt !== undefined &&
      createdAt - previousCreatedAt >= 0 &&
      createdAt - previousCreatedAt <= duplicateWindowMs
    ) {
      return false;
    }

    if (Number.isFinite(createdAt)) {
      displayedKeys.set(key, createdAt);
    }

    return true;
  });
}

function transcriptDedupeKey(event: MonitorEvent) {
  const normalizedText = event.text
    ?.toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  if (!normalizedText) {
    return "";
  }

  return `${speakerLabel(event.speaker)}:${normalizedText}`;
}

function signalsForEvent(
  record: Record<string, unknown>,
  eventType: string,
  speaker: string | null,
) {
  if (
    ["transcript.turn", "post_call_transcript"].includes(eventType) &&
    speaker?.toLowerCase() !== "caller"
  ) {
    return [];
  }

  return signalsFrom(record);
}

function signalsFrom(record: Record<string, unknown>) {
  const raw = record.signals ?? record.triggeredSignals ?? record.triggered_signals;

  if (!Array.isArray(raw)) {
    return [];
  }

  return raw.flatMap((signal) => {
    if (typeof signal === "string") {
      return signal;
    }

    if (isRecord(signal)) {
      return stringFrom(signal, "type") ?? stringFrom(signal, "name") ?? [];
    }

    return [];
  });
}

function humanizeStatus(status: string) {
  return status
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function parseEventData(data: string) {
  try {
    const parsed = JSON.parse(data) as unknown;

    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function arrayFrom(record: Record<string, unknown>, key: string) {
  const value = record[key];

  return Array.isArray(value) ? value : null;
}

function recordFrom(record: Record<string, unknown>, key: string) {
  const value = record[key];

  return isRecord(value) ? value : null;
}

function stringFrom(record: Record<string, unknown>, key: string) {
  const value = record[key];

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberFrom(record: Record<string, unknown>, key: string) {
  const value = record[key];

  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);

    return Number.isFinite(parsed) ? parsed : null;
  }

  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
