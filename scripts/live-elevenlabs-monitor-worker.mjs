#!/usr/bin/env node

import { existsSync, readFileSync } from "node:fs";
import WebSocket from "ws";

loadDotEnvLocal();

const workerName = "live-elevenlabs-monitor-worker";
const defaultMonitorWsBaseUrl = "wss://api.elevenlabs.io";
const watchMode = process.argv.includes("--watch");
const pollIntervalMs = readPollIntervalMs(process.env);
const openSockets = new Map();
const endCallSent = new Set();

if (process.env.NEXT_RUNTIME) {
  console.error(
    `[${workerName}] Refusing to run inside a Next.js request runtime. ` +
      "Run live monitoring as a separate Node worker process, not inside an API route.",
  );
  process.exit(1);
}

async function main() {
  const config = readConfig(process.env);

  if (!config.ok) {
    console.error(`[${workerName}] Missing required env: ${config.missing.join(", ")}`);
    process.exit(1);
  }

  console.info(
    `[${workerName}] Starting out-of-band ElevenLabs monitor bridge in ` +
      `${watchMode ? "watch" : "single"} mode.`,
  );

  await tick(config.value);

  if (!watchMode) {
    return;
  }

  const interval = setInterval(() => {
    void tick(config.value).catch((error) => {
      console.error(`[${workerName}] Poll tick failed: ${safeErrorMessage(error)}`);
    });
  }, pollIntervalMs);

  const stop = () => {
    clearInterval(interval);
    for (const socket of openSockets.values()) {
      socket.close(1000, "worker shutdown");
    }
    console.info(`[${workerName}] Stopped.`);
    process.exit(0);
  };

  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

async function tick(config) {
  const sessions = await pollActiveMonitorSessions(config);
  const eligibleSessions = sessions.filter(isEligibleSession);
  const eligibleIds = new Set(eligibleSessions.map((session) => session.id));

  closeInactiveSockets(eligibleIds);

  if (eligibleSessions.length === 0) {
    console.info(`[${workerName}] No active call sessions need monitoring.`);
    return;
  }

  for (const session of eligibleSessions) {
    const conversationId =
      session.conversationId ?? (await discoverConversationId(config, session));

    if (!conversationId) {
      console.info(
        `[${workerName}] Waiting for ElevenLabs conversation id for session ${session.id}.`,
      );
      continue;
    }

    connectConversationMonitor(config, {
      ...session,
      conversationId,
    });
  }
}

async function pollActiveMonitorSessions(config) {
  const headers = {
    accept: "application/json",
    ...(config.monitorAccessToken
      ? { authorization: `Bearer ${config.monitorAccessToken}` }
      : {}),
  };

  const response = await fetch(`${config.appUrl}/api/monitor/active-calls`, {
    headers,
  });

  if (!response.ok) {
    throw new Error(`Active-call API returned HTTP ${response.status}.`);
  }

  const payload = await response.json();

  if (!payload?.success || !Array.isArray(payload.data?.calls)) {
    throw new Error("Active-call API returned an unexpected response.");
  }

  return payload.data.calls;
}

async function discoverConversationId(config, session) {
  const agentId = session.agentId || config.elevenLabsAgentId;

  if (!agentId || !session.callSid) {
    return null;
  }

  const url = new URL("https://api.elevenlabs.io/v1/convai/conversations");
  url.searchParams.set("agent_id", agentId);
  url.searchParams.set("page_size", "20");
  url.searchParams.set("summary_mode", "include");

  const response = await fetch(url.toString(), {
    headers: {
      accept: "application/json",
      "xi-api-key": config.elevenLabsApiKey,
    },
  });

  if (!response.ok) {
    console.warn(
      `[${workerName}] Could not discover conversation for session ${session.id}: ` +
        `ElevenLabs returned HTTP ${response.status}.`,
    );
    return null;
  }

  const payload = await response.json();
  const candidates = Array.isArray(payload?.conversations)
    ? payload.conversations
    : [];
  const candidate = selectBestConversationCandidate(candidates, {
    agentId,
    callSid: session.callSid,
  });

  if (!candidate?.conversation_id) {
    return null;
  }

  await postLiveIngest(config, {
    ...session,
    conversationId: candidate.conversation_id,
    event: {
      type: "monitor.conversation_discovered",
      conversation_id: candidate.conversation_id,
      event_id: `conversation_discovered:${candidate.conversation_id}`,
      status: candidate.status ?? null,
    },
  });

  return candidate.conversation_id;
}

function connectConversationMonitor(config, session) {
  const key = socketKey(session);

  if (openSockets.has(key)) {
    return;
  }

  const monitorUrl =
    `${config.monitorWsBaseUrl}/v1/convai/conversations/` +
    `${encodeURIComponent(session.conversationId)}/monitor`;
  const socket = new WebSocket(monitorUrl, {
    headers: {
      "xi-api-key": config.elevenLabsApiKey,
    },
  });

  openSockets.set(key, socket);

  socket.on("open", () => {
    console.info(
      `[${workerName}] Connected monitor socket for session ${session.id} ` +
        `conversation ${session.conversationId}.`,
    );
  });

  socket.on("message", (message) => {
    void handleProviderMessage(config, session, socket, message).catch((error) => {
      console.error(
        `[${workerName}] Provider message handling failed for session ${session.id}: ` +
          safeErrorMessage(error),
      );
    });
  });

  socket.on("close", (code, reason) => {
    openSockets.delete(key);
    console.info(
      `[${workerName}] Monitor socket closed for session ${session.id} ` +
        `(code ${code}${reason.length ? `, ${reason.toString()}` : ""}).`,
    );
  });

  socket.on("error", (error) => {
    console.error(
      `[${workerName}] Monitor socket error for session ${session.id}: ` +
        safeErrorMessage(error),
    );
  });
}

async function handleProviderMessage(config, session, socket, message) {
  const event = parseProviderMessage(message);

  if (!event) {
    return;
  }

  const result = await postLiveIngest(config, {
    ...session,
    event,
  });

  if (result?.control?.command === "end_call") {
    sendEndCall(socket, session, result.control);
  }
}

async function postLiveIngest(config, input) {
  const response = await fetch(config.liveIngestUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-interceptor-webhook-secret": config.liveIngestSecret,
    },
    body: JSON.stringify({
      sessionId: input.id,
      callSid: input.callSid,
      conversationId: input.conversationId,
      agentId: input.agentId,
      event: input.event,
    }),
  });

  if (!response.ok) {
    console.warn(
      `[${workerName}] Live ingest returned HTTP ${response.status} for session ${input.id}.`,
    );
    return null;
  }

  const payload = await response.json();

  if (!payload?.success) {
    console.warn(`[${workerName}] Live ingest rejected an event for session ${input.id}.`);
    return null;
  }

  return payload.data;
}

function sendEndCall(socket, session, control) {
  const key = socketKey(session);

  if (endCallSent.has(key) || socket.readyState !== WebSocket.OPEN) {
    return;
  }

  endCallSent.add(key);

  const instruction =
    `Safety supervisor decision: ${control.reason}. ` +
    `Instruction to Jane: ${control.message}`;

  socket.send(
    JSON.stringify({
      command_type: "contextual_update",
      parameters: {
        contextual_update: instruction,
      },
    }),
  );
  socket.send(
    JSON.stringify({
      command_type: "end_call",
    }),
  );
  console.warn(
    `[${workerName}] Sent end_call command for session ${session.id} ` +
      `conversation ${session.conversationId}.`,
  );
}

function closeInactiveSockets(eligibleIds) {
  for (const [key, socket] of openSockets.entries()) {
    const sessionId = key.split(":", 1)[0];

    if (eligibleIds.has(sessionId)) {
      continue;
    }

    socket.close(1000, "session no longer active");
    openSockets.delete(key);
    endCallSent.delete(key);
  }
}

function isEligibleSession(session) {
  return (
    session &&
    ["starting", "active"].includes(session.status) &&
    !["ended", "finalized", "failed"].includes(session.status) &&
    !["ended", "unavailable", "error"].includes(session.monitoringStatus)
  );
}

function selectBestConversationCandidate(candidates, input) {
  if (candidates.length === 0) {
    return null;
  }

  const scored = candidates
    .map((candidate) => ({
      candidate,
      score: scoreConversationCandidate(candidate, input),
    }))
    .sort((left, right) => right.score - left.score);
  const best = scored[0];

  if (best.score > 0 || candidates.length === 1) {
    return best.candidate;
  }

  return null;
}

function scoreConversationCandidate(candidate, input) {
  const serialized = JSON.stringify(candidate).toLowerCase();
  const callSid = input.callSid.toLowerCase();
  const status = String(candidate.status ?? "").toLowerCase();

  return [
    candidate.agent_id === input.agentId ? 10 : 0,
    serialized.includes(callSid) ? 100 : 0,
    ["active", "in_progress", "initiated", "processing"].some((value) =>
      status.includes(value),
    )
      ? 5
      : 0,
  ].reduce((total, score) => total + score, 0);
}

function parseProviderMessage(message) {
  const raw =
    typeof message === "string"
      ? message
      : Buffer.isBuffer(message)
        ? message.toString("utf8")
        : message instanceof ArrayBuffer
          ? Buffer.from(message).toString("utf8")
        : Array.isArray(message)
          ? Buffer.concat(message).toString("utf8")
          : String(message);

  try {
    return JSON.parse(raw);
  } catch {
    console.warn(`[${workerName}] Ignored non-JSON provider monitor message.`);
    return null;
  }
}

function socketKey(session) {
  return `${session.id}:${session.conversationId}`;
}

function readConfig(env) {
  const appUrl = normalizeBaseUrl(env.APP_URL || env.NEXT_PUBLIC_APP_URL);
  const liveIngestUrl =
    env.LIVE_MONITOR_INGEST_URL?.trim() ||
    (appUrl ? `${appUrl}/api/elevenlabs/live-ingest` : "");
  const value = {
    appUrl,
    liveIngestUrl,
    elevenLabsApiKey: env.ELEVENLABS_API_KEY?.trim(),
    elevenLabsAgentId: env.ELEVENLABS_AGENT_ID?.trim(),
    liveIngestSecret: env.ELEVENLABS_LIVE_INGEST_SECRET?.trim(),
    monitorAccessToken:
      env.MONITOR_ACCESS_TOKEN?.trim().length >= 43
        ? env.MONITOR_ACCESS_TOKEN.trim()
        : "",
    monitorWsBaseUrl: normalizeBaseUrl(
      env.ELEVENLABS_MONITOR_WS_BASE_URL || defaultMonitorWsBaseUrl,
    ),
  };
  const missing = Object.entries(value)
    .filter(([, entry]) => !entry)
    .map(([key]) => envNameForConfigKey(key));

  return missing.length > 0 ? { ok: false, missing } : { ok: true, value };
}

function normalizeBaseUrl(value) {
  return value?.trim().replace(/\/$/, "") || "";
}

function envNameForConfigKey(key) {
  return {
    appUrl: "APP_URL",
    liveIngestUrl: "LIVE_MONITOR_INGEST_URL",
    elevenLabsApiKey: "ELEVENLABS_API_KEY",
    elevenLabsAgentId: "ELEVENLABS_AGENT_ID",
    liveIngestSecret: "ELEVENLABS_LIVE_INGEST_SECRET",
    monitorAccessToken: "MONITOR_ACCESS_TOKEN",
  }[key];
}

function readPollIntervalMs(env) {
  const parsed = Number(env.ELEVENLABS_MONITOR_POLL_INTERVAL_MS);

  return Number.isFinite(parsed) && parsed >= 1_000 ? parsed : 5_000;
}

function loadDotEnvLocal(path = ".env.local") {
  if (!existsSync(path)) {
    return;
  }

  const lines = readFileSync(path, "utf8").split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const separator = trimmed.indexOf("=");

    if (separator <= 0) {
      continue;
    }

    const key = trimmed.slice(0, separator).trim();
    const value = unquoteEnvValue(trimmed.slice(separator + 1).trim());

    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

function unquoteEnvValue(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function safeErrorMessage(error) {
  return error instanceof Error ? error.message : "Unknown worker error";
}

void main().catch((error) => {
  console.error(`[${workerName}] Fatal error: ${safeErrorMessage(error)}`);
  process.exit(1);
});
