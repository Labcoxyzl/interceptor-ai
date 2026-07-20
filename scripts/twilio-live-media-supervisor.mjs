#!/usr/bin/env node
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { URLSearchParams } from "node:url";

import { WebSocket, WebSocketServer } from "ws";

const workerName = "twilio-live-media-supervisor";
const args = new Set(process.argv.slice(2));
const watchMode = args.has("--watch");
const openSockets = new Set();
const activeSessionsByCallSid = new Map();
const streamStartedCallSids = new Set();
const endedCallSids = new Set();

async function main() {
  const config = readConfig(process.env);
  const { server, wss } = await startMediaServer(config);

  console.info(
    `[${workerName}] Listening for Twilio Media Streams on port ${config.port}.`,
  );
  console.info(`[${workerName}] Twilio stream URL: ${config.twilioMediaStreamUrl}`);

  try {
    do {
      try {
        await attachStreamsForActiveCalls(config);
      } catch (error) {
        console.warn(
          `[${workerName}] Active call poll failed; ` +
            `${watchMode ? "retrying" : "exiting"}: ${safeError(error)}`,
        );

        if (!watchMode) {
          throw error;
        }
      }

      if (!watchMode) {
        break;
      }

      await delay(config.pollIntervalMs);
    } while (watchMode);
  } finally {
    if (!watchMode) {
      await closeServer(server, wss);
    }
  }
}

async function startMediaServer(config) {
  const server = createServer((_request, response) => {
    response.statusCode = 404;
    response.setHeader("content-type", "text/plain; charset=utf-8");
    response.end("Not found");
  });
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    perMessageDeflate: false,
  });

  server.on("upgrade", (request, socket, head) => {
    if (request.url !== config.mediaStreamTarget) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }

    if (!hasValidTwilioSignature(config, request)) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }

    wss.handleUpgrade(request, socket, head, (webSocket) => {
      wss.emit("connection", webSocket, request);
    });
  });

  wss.on("connection", (socket, request) => {
    openSockets.add(socket);
    handleTwilioMediaSocket(config, socket, request).catch((error) => {
      console.error(`[${workerName}] Twilio media socket failed: ${safeError(error)}`);
      socket.close();
    });
    socket.on("close", () => {
      openSockets.delete(socket);
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, () => {
      server.off("error", reject);
      resolve();
    });
  });

  return { server, wss };
}

async function attachStreamsForActiveCalls(config) {
  const sessions = await fetchActiveSessions(config);
  const currentCallSids = new Set(
    sessions.filter(shouldAttachStream).map((session) => session.callSid),
  );

  for (const callSid of activeSessionsByCallSid.keys()) {
    if (!currentCallSids.has(callSid)) {
      activeSessionsByCallSid.delete(callSid);
      streamStartedCallSids.delete(callSid);
    }
  }

  for (const session of sessions) {
    if (!shouldAttachStream(session)) {
      continue;
    }

    activeSessionsByCallSid.set(session.callSid, session);

    if (streamStartedCallSids.has(session.callSid)) {
      continue;
    }

    try {
      await createTwilioStream(config, session);
      streamStartedCallSids.add(session.callSid);
      console.info(
        `[${workerName}] Requested Twilio Media Stream for call ${session.callSid}.`,
      );
    } catch (error) {
      if (isTwilioNotFound(error)) {
        endedCallSids.add(session.callSid);
      }

      console.warn(
        `[${workerName}] Could not start media stream for call ${session.callSid}: ` +
          safeError(error),
      );
    }
  }
}

async function fetchActiveSessions(config) {
  const response = await fetch(`${config.appUrl}/api/monitor/active-calls`, {
    headers: monitorHeaders(config),
  });

  if (!response.ok) {
    throw new Error(`active call fetch returned HTTP ${response.status}`);
  }

  const payload = await response.json();
  const calls = payload?.data?.calls ?? payload?.calls ?? [];

  return Array.isArray(calls) ? calls.map(normalizeSession).filter(Boolean) : [];
}

function shouldAttachStream(session) {
  return (
    session.callSid &&
    !endedCallSids.has(session.callSid) &&
    ["starting", "active"].includes(session.status) &&
    !["ended", "error"].includes(session.monitoringStatus)
  );
}

async function createTwilioStream(config, session) {
  const params = new URLSearchParams({
    Url: config.twilioMediaStreamUrl,
    Track: config.track,
    Name: `interceptor-${session.callSid.slice(-18)}`,
  });
  const response = await fetch(
    `${config.twilioApiBaseUrl}/2010-04-01/Accounts/` +
      `${encodeURIComponent(config.twilioAccountSid)}/Calls/` +
      `${encodeURIComponent(session.callSid)}/Streams.json`,
    {
      method: "POST",
      headers: twilioHeaders(config),
      body: params,
    },
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`Twilio Streams API HTTP ${response.status}: ${redact(body)}`);
  }
}

async function handleTwilioMediaSocket(config, socket) {
  const session = {
    callSid: null,
    streamSid: null,
    startedAt: Date.now(),
    sequence: 0,
    scribeByTrack: new Map(),
    recentTranscriptKeys: new Map(),
  };

  socket.on("message", (message) => {
    void handleTwilioMessage(config, session, socket, message).catch((error) => {
      console.error(`[${workerName}] Twilio message handling failed: ${safeError(error)}`);
    });
  });

  socket.on("close", () => {
    closeScribeSessions(session);
  });

  socket.on("error", (error) => {
    console.error(`[${workerName}] Twilio socket error: ${safeError(error)}`);
  });
}

async function handleTwilioMessage(config, session, socket, message) {
  const event = parseJson(message);

  if (!event) {
    return;
  }

  if (event.event === "start") {
    const accountSid = stringFrom(event.start, "accountSid");
    const callSid = stringFrom(event.start, "callSid");
    const streamSid = stringFrom(event.start, "streamSid");

    if (
      accountSid !== config.twilioAccountSid ||
      !callSid ||
      !activeSessionsByCallSid.has(callSid)
    ) {
      socket.close(1008, "Unauthorized stream");
      return;
    }

    session.callSid = callSid;
    session.streamSid = streamSid;

    console.info(
      `[${workerName}] Twilio stream started for call ` +
        `${session.callSid ?? "unknown"} stream ${session.streamSid ?? "unknown"}.`,
    );
    return;
  }

  if (event.event === "media") {
    const media = isRecord(event.media) ? event.media : null;
    const payload = stringFrom(media, "payload");
    const track = normalizeTrack(stringFrom(media, "track"));

    if (!payload || !session.callSid || !shouldProcessTrack(config, track)) {
      return;
    }

    getScribeSession(config, session, track).sendAudio(payload);
    return;
  }

  if (event.event === "stop") {
    closeScribeSessions(session);

    if (session.callSid) {
      activeSessionsByCallSid.delete(session.callSid);
      streamStartedCallSids.delete(session.callSid);
      console.info(`[${workerName}] Twilio stream stopped for call ${session.callSid}.`);
    }

    socket.close();
  }
}

function getScribeSession(config, session, track) {
  const existing = session.scribeByTrack.get(track);

  if (existing) {
    return existing;
  }

  const scribe = new ScribeSession({
    config,
    callSession: session,
    track,
    speaker: track === "outbound" ? "agent" : "caller",
  });
  session.scribeByTrack.set(track, scribe);

  return scribe;
}

class ScribeSession {
  constructor({ config, callSession, track, speaker }) {
    this.config = config;
    this.callSession = callSession;
    this.track = track;
    this.speaker = speaker;
    this.pendingAudio = [];
    this.closed = false;
    this.socket = new WebSocket(scribeUrl(config), {
      headers: {
        "xi-api-key": config.elevenLabsApiKey,
      },
    });

    this.socket.on("open", () => {
      for (const payload of this.pendingAudio.splice(0)) {
        this.sendAudio(payload);
      }
    });

    this.socket.on("message", (message) => {
      void this.handleScribeMessage(message).catch((error) => {
        console.error(`[${workerName}] Scribe message handling failed: ${safeError(error)}`);
      });
    });

    this.socket.on("error", (error) => {
      console.error(
        `[${workerName}] Scribe socket error for ${track}: ${safeError(error)}`,
      );
    });

    this.socket.on("close", () => {
      this.closed = true;
    });
  }

  sendAudio(audioBase64) {
    if (this.closed) {
      return;
    }

    if (this.socket.readyState !== WebSocket.OPEN) {
      if (this.pendingAudio.length < this.config.maxPendingAudioChunks) {
        this.pendingAudio.push(audioBase64);
      }

      return;
    }

    this.socket.send(
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: audioBase64,
        commit: false,
      }),
    );
  }

  async handleScribeMessage(message) {
    const event = parseJson(message);

    if (!event || !this.callSession.callSid) {
      return;
    }

    const messageType = stringFrom(event, "message_type");

    if (messageType?.includes("error")) {
      console.warn(`[${workerName}] Scribe returned ${messageType}: ${redact(message)}`);
      return;
    }

    if (messageType !== "committed_transcript") {
      return;
    }

    const text = stringFrom(event, "text")?.trim();

    if (!text) {
      return;
    }

    await postTranscript(this.config, this.callSession, {
      speaker: this.speaker,
      track: this.track,
      text,
      providerEvent: event,
    });
  }

  close() {
    if (this.closed || this.socket.readyState === WebSocket.CLOSED) {
      return;
    }

    if (this.socket.readyState === WebSocket.OPEN) {
      this.socket.send(
        JSON.stringify({
          message_type: "input_audio_chunk",
          audio_base_64: "",
          commit: true,
        }),
      );
    }

    this.socket.close();
    this.closed = true;
  }
}

async function postTranscript(config, callSession, transcript) {
  if (shouldSkipDuplicateTranscript(config, callSession, transcript)) {
    console.info(
      `[${workerName}] Skipped repeated ${transcript.speaker} transcript for ` +
        `call ${callSession.callSid}.`,
    );
    return;
  }

  const session = activeSessionsByCallSid.get(callSession.callSid);

  if (!session) {
    console.warn(
      `[${workerName}] Dropped transcript for an inactive Twilio call.`,
    );
    return;
  }
  const sequence = (callSession.sequence += 1);
  const conversationId = session.conversationId ?? `twilio-media-${callSession.callSid}`;
  const providerEventId =
    `twilio-scribe-${callSession.streamSid ?? "unknown"}-` +
    `${transcript.track}-${sequence}-${stableFragment(transcript.text)}`;
  const event =
    transcript.speaker === "agent"
      ? {
          type: "agent_response",
          conversation_id: conversationId,
          event_id: providerEventId,
          agent_response: {
            message: transcript.text,
            is_final: true,
          },
          source: "twilio_scribe",
          track: transcript.track,
          timestamp: new Date().toISOString(),
          time_in_call_secs: elapsedSeconds(callSession),
        }
      : {
          type: "user_transcript",
          conversation_id: conversationId,
          event_id: providerEventId,
          user_transcript: {
            message: transcript.text,
            is_final: true,
          },
          source: "twilio_scribe",
          track: transcript.track,
          timestamp: new Date().toISOString(),
          time_in_call_secs: elapsedSeconds(callSession),
        };
  const response = await fetch(config.liveIngestUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-interceptor-webhook-secret": config.liveIngestSecret,
    },
    body: JSON.stringify({
      sessionId: session.id ?? callSession.callSid,
      callSid: callSession.callSid,
      conversationId,
      agentId: session.agentId,
      event,
    }),
  });

  if (!response.ok) {
    console.warn(
      `[${workerName}] Live ingest HTTP ${response.status} for call ${callSession.callSid}.`,
    );
    return;
  }

  const payload = await response.json();
  const control = payload?.data?.control;

  if (control?.command === "end_call") {
    await endTwilioCall(config, callSession.callSid, control);
  }
}

function shouldSkipDuplicateTranscript(config, callSession, transcript) {
  const normalized = normalizeTranscriptForDedupe(transcript.text);

  if (!normalized) {
    return false;
  }

  const now = Date.now();
  const windowMs = config.duplicateTranscriptWindowMs;

  for (const [key, seenAt] of callSession.recentTranscriptKeys) {
    if (now - seenAt > windowMs) {
      callSession.recentTranscriptKeys.delete(key);
    }
  }

  const key = `${transcript.speaker}:${transcript.track}:${normalized}`;

  if (callSession.recentTranscriptKeys.has(key)) {
    return true;
  }

  callSession.recentTranscriptKeys.set(key, now);
  return false;
}

function normalizeTranscriptForDedupe(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function endTwilioCall(config, callSid, control) {
  if (endedCallSids.has(callSid)) {
    return;
  }

  endedCallSids.add(callSid);
  activeSessionsByCallSid.delete(callSid);
  streamStartedCallSids.delete(callSid);

  const response = await fetch(
    `${config.twilioApiBaseUrl}/2010-04-01/Accounts/` +
      `${encodeURIComponent(config.twilioAccountSid)}/Calls/` +
      `${encodeURIComponent(callSid)}.json`,
    {
      method: "POST",
      headers: twilioHeaders(config),
      body: new URLSearchParams({ Status: "completed" }),
    },
  );

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    console.warn(
      `[${workerName}] Twilio end-call failed for ${callSid}: ` +
        `HTTP ${response.status} ${redact(body)}`,
    );
    return;
  }

  console.info(
    `[${workerName}] Ended call ${callSid} after supervisor decision ` +
      `${control.reason ?? "end_call"}.`,
  );
}

function closeScribeSessions(session) {
  for (const scribe of session.scribeByTrack.values()) {
    scribe.close();
  }

  session.scribeByTrack.clear();
}

function scribeUrl(config) {
  const params = new URLSearchParams({
    model_id: config.scribeModel,
    audio_format: config.scribeAudioFormat,
    commit_strategy: "vad",
    vad_silence_threshold_secs: String(config.scribeVadSilenceThresholdSecs),
    min_speech_duration_ms: String(config.scribeMinSpeechDurationMs),
    min_silence_duration_ms: String(config.scribeMinSilenceDurationMs),
  });

  if (config.scribeLanguageCode) {
    params.set("language_code", config.scribeLanguageCode);
  }

  return `${config.elevenLabsScribeWsBaseUrl}/v1/speech-to-text/realtime?${params}`;
}

function monitorHeaders(config) {
  return config.monitorAccessToken
    ? { authorization: `Bearer ${config.monitorAccessToken}` }
    : {};
}

function twilioHeaders(config) {
  return {
    authorization:
      "Basic " +
      Buffer.from(`${config.twilioAccountSid}:${config.twilioAuthToken}`).toString(
        "base64",
      ),
    "content-type": "application/x-www-form-urlencoded",
  };
}

function readConfig(env) {
  const appUrl = normalizeBaseUrl(
    env.APP_URL?.trim() || env.NEXT_PUBLIC_APP_URL?.trim() || "",
  );
  const liveIngestUrl = normalizeUrl(
    env.LIVE_MONITOR_INGEST_URL?.trim() ||
      (appUrl ? `${appUrl}/api/elevenlabs/live-ingest` : ""),
  );
  const twilioMediaStreamUrl = normalizeUrl(env.TWILIO_MEDIA_STREAM_URL?.trim() ?? "");
  const parsedMediaUrl = twilioMediaStreamUrl ? new URL(twilioMediaStreamUrl) : null;
  const config = {
    appUrl,
    liveIngestUrl,
    liveIngestSecret: env.ELEVENLABS_LIVE_INGEST_SECRET?.trim(),
    monitorAccessToken: env.MONITOR_ACCESS_TOKEN?.trim(),
    elevenLabsApiKey: env.ELEVENLABS_API_KEY?.trim(),
    elevenLabsScribeWsBaseUrl: normalizeBaseUrl(
      env.ELEVENLABS_SCRIBE_WS_BASE_URL?.trim() || "wss://api.elevenlabs.io",
    ),
    scribeModel: env.ELEVENLABS_SCRIBE_MODEL?.trim() || "scribe_v2_realtime",
    scribeAudioFormat: env.ELEVENLABS_SCRIBE_AUDIO_FORMAT?.trim() || "ulaw_8000",
    scribeLanguageCode: env.ELEVENLABS_SCRIBE_LANGUAGE_CODE?.trim() || "en",
    scribeVadSilenceThresholdSecs: readNumber(
      env.ELEVENLABS_SCRIBE_VAD_SILENCE_THRESHOLD_SECS,
      0.7,
    ),
    scribeMinSpeechDurationMs: readInteger(
      env.ELEVENLABS_SCRIBE_MIN_SPEECH_DURATION_MS,
      100,
    ),
    scribeMinSilenceDurationMs: readInteger(
      env.ELEVENLABS_SCRIBE_MIN_SILENCE_DURATION_MS,
      100,
    ),
    maxPendingAudioChunks: readInteger(env.TWILIO_MEDIA_MAX_PENDING_CHUNKS, 100),
    duplicateTranscriptWindowMs: readInteger(
      env.TWILIO_MEDIA_DUPLICATE_TRANSCRIPT_WINDOW_MS,
      15_000,
    ),
    twilioAccountSid: env.TWILIO_ACCOUNT_SID?.trim(),
    twilioAuthToken: env.TWILIO_AUTH_TOKEN?.trim(),
    twilioApiBaseUrl: normalizeBaseUrl(
      env.TWILIO_API_BASE_URL?.trim() || "https://api.twilio.com",
    ),
    twilioMediaStreamUrl,
    mediaStreamTarget: parsedMediaUrl
      ? `${parsedMediaUrl.pathname}${parsedMediaUrl.search}`
      : "/twilio-media",
    port: readInteger(env.TWILIO_MEDIA_STREAM_PORT ?? env.PORT, 8787),
    track: normalizeRequestedTrack(env.TWILIO_MEDIA_STREAM_TRACKS),
    pollIntervalMs: readInteger(env.TWILIO_MEDIA_SUPERVISOR_POLL_INTERVAL_MS, 2_000),
  };
  const required = {
    appUrl: "APP_URL or NEXT_PUBLIC_APP_URL",
    liveIngestUrl: "LIVE_MONITOR_INGEST_URL",
    liveIngestSecret: "ELEVENLABS_LIVE_INGEST_SECRET",
    monitorAccessToken: "MONITOR_ACCESS_TOKEN",
    elevenLabsApiKey: "ELEVENLABS_API_KEY",
    twilioAccountSid: "TWILIO_ACCOUNT_SID",
    twilioAuthToken: "TWILIO_AUTH_TOKEN",
    twilioMediaStreamUrl: "TWILIO_MEDIA_STREAM_URL",
  };
  const missing = Object.entries(required)
    .filter(([key]) => !config[key])
    .map(([, envName]) => envName);

  if (missing.length > 0) {
    throw new Error(`Missing required config: ${missing.join(", ")}`);
  }

  if (
    config.monitorAccessToken.length < 43 ||
    !/^[A-Za-z0-9_-]+$/.test(config.monitorAccessToken)
  ) {
    throw new Error(
      "MONITOR_ACCESS_TOKEN must contain at least 43 URL-safe characters",
    );
  }

  return config;
}

function normalizeSession(row) {
  if (!isRecord(row)) {
    return null;
  }

  const callSid = stringFrom(row, "callSid") ?? stringFrom(row, "call_sid");

  if (!callSid) {
    return null;
  }

  return {
    id: stringFrom(row, "id") ?? callSid,
    callSid,
    conversationId:
      stringFrom(row, "conversationId") ?? stringFrom(row, "conversation_id"),
    agentId: stringFrom(row, "agentId") ?? stringFrom(row, "agent_id") ?? "unknown",
    status: stringFrom(row, "status") ?? "active",
    monitoringStatus:
      stringFrom(row, "monitoringStatus") ??
      stringFrom(row, "monitoring_status") ??
      "streaming",
  };
}

function shouldProcessTrack(config, track) {
  if (config.track === "both_tracks") {
    return track === "inbound" || track === "outbound";
  }

  return config.track === `${track}_track`;
}

function normalizeTrack(track) {
  return track === "outbound" ? "outbound" : "inbound";
}

function normalizeRequestedTrack(value) {
  const normalized = value?.trim();

  if (
    normalized === "inbound_track" ||
    normalized === "outbound_track" ||
    normalized === "both_tracks"
  ) {
    return normalized;
  }

  return "both_tracks";
}

function parseJson(message) {
  try {
    return JSON.parse(message.toString());
  } catch {
    return null;
  }
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringFrom(record, key) {
  const value = isRecord(record) ? record[key] : undefined;

  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function elapsedSeconds(session) {
  return Math.max(0, Math.round((Date.now() - session.startedAt) / 1_000));
}

function stableFragment(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function readInteger(value, fallback) {
  const parsed = Number.parseInt(value ?? "", 10);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readNumber(value, fallback) {
  const parsed = Number.parseFloat(value ?? "");

  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeBaseUrl(value) {
  return value.replace(/\/$/, "");
}

function normalizeUrl(value) {
  return value.trim().replace(/\/$/, "");
}

function hasValidTwilioSignature(config, request) {
  const signature = request.headers["x-twilio-signature"];

  if (typeof signature !== "string") {
    return false;
  }

  const expected = createHmac("sha1", config.twilioAuthToken)
    .update(config.twilioMediaStreamUrl)
    .digest();
  const provided = Buffer.from(signature, "base64");

  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

function rejectUpgrade(socket, statusCode, statusText) {
  socket.end(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n` +
      "Connection: close\r\n" +
      "Content-Length: 0\r\n" +
      "\r\n",
  );
}

function redact(value) {
  return String(value)
    .replace(/AC[0-9a-fA-F]{32}/g, "AC...redacted")
    .replace(/CA[0-9a-fA-F]{32}/g, "CA...redacted")
    .slice(0, 500);
}

function safeError(error) {
  return error instanceof Error ? error.message : String(error);
}

function isTwilioNotFound(error) {
  return safeError(error).includes("Twilio Streams API HTTP 404");
}

async function closeServer(server, wss) {
  for (const socket of openSockets) {
    socket.close();
  }

  await new Promise((resolve) => wss.close(resolve));
  await new Promise((resolve) => server.close(resolve));
}

main().catch((error) => {
  console.error(`[${workerName}] ${safeError(error)}`);
  process.exitCode = 1;
});
