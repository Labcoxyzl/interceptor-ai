"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type ReasoningEntry = {
  id: string;
  sessionId: string;
  conversationId: string | null;
  eventType: string;
  speaker: string | null;
  text: string | null;
  signals: unknown[];
  riskDelta: number;
  providerEvent: unknown;
  providerEventAt: string | null;
  createdAt: string;
};

type ConnectionState = "connecting" | "live" | "error";

const KIND_COLORS: Record<string, string> = {
  "risk.updated": "#f59e0b",
  "decision.updated": "#ef4444",
  "transcript.turn": "#38bdf8",
  "post_call_transcript": "#38bdf8",
};

export function ReasoningLogViewer({ sessionId }: { sessionId: string | null }) {
  const [entries, setEntries] = useState<ReasoningEntry[]>([]);
  const [state, setState] = useState<ConnectionState>("connecting");
  const [paused, setPaused] = useState(false);
  const seen = useRef<Set<string>>(new Set());

  const streamUrl = useMemo(() => {
    const url = new URL(
      "/api/monitor/reasoning",
      typeof window === "undefined" ? "http://localhost" : window.location.origin,
    );
    url.searchParams.set("stream", "1");
    if (sessionId) {
      url.searchParams.set("sessionId", sessionId);
    }
    return url.pathname + url.search;
  }, [sessionId]);

  useEffect(() => {
    if (paused) {
      return;
    }

    seen.current = new Set();
    const source = new EventSource(streamUrl);
    const onEntry = (event: MessageEvent<string>) => {
      try {
        const entry = JSON.parse(event.data) as ReasoningEntry;
        if (seen.current.has(entry.id)) {
          return;
        }
        seen.current.add(entry.id);
        setState("live");
        setEntries((prev) => [entry, ...prev].slice(0, 500));
      } catch {
        // ignore malformed frames
      }
    };

    source.addEventListener("open", () => setState("live"));
    source.addEventListener("risk.updated", onEntry as EventListener);
    source.addEventListener("decision.updated", onEntry as EventListener);
    source.addEventListener("transcript.turn", onEntry as EventListener);
    source.addEventListener("monitor.error", () => setState("error"));
    source.onerror = () => setState("error");

    return () => source.close();
  }, [streamUrl, paused]);

  return (
    <main
      style={{
        minHeight: "100vh",
        background: "#0b0f17",
        color: "#e5e7eb",
        fontFamily:
          "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
        padding: "20px",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: "12px",
          marginBottom: "16px",
          flexWrap: "wrap",
        }}
      >
        <h1 style={{ fontSize: "15px", margin: 0, fontWeight: 600 }}>
          Reasoning agent - live log
        </h1>
        <StatusPill state={state} />
        {sessionId ? (
          <span style={{ fontSize: "12px", opacity: 0.7 }}>
            session: {sessionId}
          </span>
        ) : (
          <span style={{ fontSize: "12px", opacity: 0.7 }}>all sessions</span>
        )}
        <button
          type="button"
          onClick={() => setPaused((value) => !value)}
          style={{
            marginLeft: "auto",
            background: paused ? "#f59e0b" : "#1f2937",
            color: paused ? "#0b0f17" : "#e5e7eb",
            border: "1px solid #374151",
            borderRadius: "6px",
            padding: "4px 10px",
            fontSize: "12px",
            cursor: "pointer",
          }}
        >
          {paused ? "Resume" : "Pause"}
        </button>
        <button
          type="button"
          onClick={() => {
            seen.current = new Set();
            setEntries([]);
          }}
          style={{
            background: "#1f2937",
            color: "#e5e7eb",
            border: "1px solid #374151",
            borderRadius: "6px",
            padding: "4px 10px",
            fontSize: "12px",
            cursor: "pointer",
          }}
        >
          Clear
        </button>
      </header>

      {entries.length === 0 ? (
        <p style={{ opacity: 0.6, fontSize: "13px" }}>
          Waiting for reasoning events... start or wait for a live call.
        </p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {entries.map((entry) => (
            <EntryCard key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </main>
  );
}

function EntryCard({ entry }: { entry: ReasoningEntry }) {
  const color = KIND_COLORS[entry.eventType] ?? "#9ca3af";
  const time = new Date(entry.createdAt).toLocaleTimeString();

  return (
    <section
      style={{
        border: `1px solid #1f2937`,
        borderLeft: `3px solid ${color}`,
        borderRadius: "8px",
        background: "#0f1623",
        padding: "10px 12px",
      }}
    >
      <div
        style={{
          display: "flex",
          gap: "10px",
          alignItems: "baseline",
          marginBottom: "6px",
          fontSize: "12px",
        }}
      >
        <strong style={{ color }}>{entry.eventType}</strong>
        {entry.speaker ? (
          <span style={{ opacity: 0.8 }}>{entry.speaker}</span>
        ) : null}
        <span style={{ marginLeft: "auto", opacity: 0.5 }}>{time}</span>
      </div>
      {entry.text ? (
        <p style={{ margin: "0 0 8px", fontSize: "13px", color: "#cbd5e1" }}>
          {entry.text}
        </p>
      ) : null}
      <pre
        style={{
          margin: 0,
          fontSize: "12px",
          lineHeight: 1.5,
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          color: "#a7f3d0",
        }}
      >
        {JSON.stringify(
          {
            riskDelta: entry.riskDelta,
            signals: entry.signals,
            providerEvent: entry.providerEvent,
          },
          null,
          2,
        )}
      </pre>
    </section>
  );
}

function StatusPill({ state }: { state: ConnectionState }) {
  const map: Record<ConnectionState, { label: string; color: string }> = {
    connecting: { label: "connecting", color: "#9ca3af" },
    live: { label: "live", color: "#22c55e" },
    error: { label: "reconnecting", color: "#ef4444" },
  };
  const { label, color } = map[state];

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        fontSize: "12px",
        color,
      }}
    >
      <span
        style={{
          width: "8px",
          height: "8px",
          borderRadius: "999px",
          background: color,
          display: "inline-block",
        }}
      />
      {label}
    </span>
  );
}
