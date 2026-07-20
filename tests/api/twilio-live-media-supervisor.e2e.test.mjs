import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

const liveIngestSecretFixture = "live-ingest-secret-fixture";
const elevenLabsApiKeyFixture = "elevenlabs-api-key-fixture";
const twilioAccountSidFixture = "AC11111111111111111111111111111111";
const twilioAuthTokenFixture = "twilio-auth-token-fixture";
const callSidFixture = "CA22222222222222222222222222222222";
const monitorAccessTokenFixture = "monitor-access-token-fixture-32-characters-minimum";

describe("Twilio live media supervisor E2E", () => {
  it("attaches media to a live call, ingests Scribe transcripts, and ends the call", async () => {
    const ingestedEvents = [];
    const twilioRequests = [];
    const appServer = createServer(async (request, response) => {
      if (request.url === "/api/monitor/active-calls" && request.method === "GET") {
        return sendJson(response, {
          success: true,
          data: {
            calls: [
              {
                id: callSidFixture,
                callSid: callSidFixture,
                conversationId: "twilio-media-conv",
                agentId: "agent_jane",
                status: "active",
                monitoringStatus: "streaming",
              },
            ],
          },
        });
      }

      if (request.url === "/api/elevenlabs/live-ingest" && request.method === "POST") {
        expect(request.headers["x-interceptor-webhook-secret"]).toBe(
          liveIngestSecretFixture,
        );
        ingestedEvents.push(JSON.parse(await readRequestBody(request)));

        return sendJson(response, {
          success: true,
          data: {
            control: {
              command: "end_call",
              reason: "malicious_or_high_risk_scam",
              message: "Use the door excuse and terminate the call immediately.",
            },
          },
        });
      }

      response.statusCode = 404;
      response.end("Not found");
    });
    const twilioServer = createServer(async (request, response) => {
      const body = await readRequestBody(request);
      twilioRequests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body,
      });

      if (request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`)) {
        return sendJson(response, { sid: "MZ111", status: "in-progress" });
      }

      if (request.url?.endsWith(`/Calls/${callSidFixture}.json`)) {
        return sendJson(response, { sid: callSidFixture, status: "completed" });
      }

      response.statusCode = 404;
      response.end("Not found");
    });
    const scribeHttpServer = createServer();
    const scribeServer = new WebSocketServer({ server: scribeHttpServer });
    const scribeAudioChunks = [];
    const transcriptIngested = new Promise((resolve, reject) => {
      scribeServer.once("connection", (socket, request) => {
        try {
          expect(request.url).toContain("/v1/speech-to-text/realtime?");
          expect(request.url).toContain("audio_format=ulaw_8000");
          expect(request.headers["xi-api-key"]).toBe(elevenLabsApiKeyFixture);
        } catch (error) {
          reject(error);
          return;
        }

        socket.on("message", (message) => {
          const parsed = JSON.parse(message.toString());
          scribeAudioChunks.push(parsed);

          if (parsed.audio_base_64) {
            socket.send(
              JSON.stringify({
                message_type: "committed_transcript",
                text: "This is DBS security. Transfer money now and keep it secret.",
              }),
            );
          }
        });
      });
      const interval = setInterval(() => {
        if (ingestedEvents.length > 0) {
          clearInterval(interval);
          resolve();
        }
      }, 25);
    });

    try {
      await Promise.all([
        listen(appServer),
        listen(twilioServer),
        listen(scribeHttpServer),
      ]);
      const mediaPort = await getFreePort();
      const mediaUrl = `ws://127.0.0.1:${mediaPort}/twilio-media`;
      const worker = spawn(
        process.execPath,
        ["scripts/twilio-live-media-supervisor.mjs", "--watch"],
        {
          cwd: process.cwd(),
          env: {
            HOME: process.env.HOME,
            PATH: process.env.PATH,
            NODE_ENV: "test",
            APP_URL: serverUrl(appServer),
            LIVE_MONITOR_INGEST_URL: `${serverUrl(appServer)}/api/elevenlabs/live-ingest`,
            ELEVENLABS_API_KEY: elevenLabsApiKeyFixture,
            ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecretFixture,
            ELEVENLABS_SCRIBE_WS_BASE_URL: serverUrl(scribeHttpServer).replace(
              "http://",
              "ws://",
            ),
            TWILIO_ACCOUNT_SID: twilioAccountSidFixture,
            TWILIO_AUTH_TOKEN: twilioAuthTokenFixture,
            TWILIO_API_BASE_URL: serverUrl(twilioServer),
            TWILIO_MEDIA_STREAM_PORT: String(mediaPort),
            TWILIO_MEDIA_STREAM_URL: mediaUrl,
            TWILIO_MEDIA_SUPERVISOR_POLL_INTERVAL_MS: "100",
            MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const output = collectOutput(worker);

      try {
        await waitFor(() =>
          twilioRequests.some((request) =>
            request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`),
          ),
        );
        await sendTwilioMedia(mediaUrl);
        await Promise.race([
          transcriptIngested,
          onceChildExit(worker).then((code) => {
            throw new Error(`Worker exited early with code ${code}.\n${output()}`);
          }),
          delay(8_000).then(() => {
            throw new Error(`Timed out waiting for transcript ingest.\n${output()}`);
          }),
        ]);
        await waitFor(() =>
          twilioRequests.some((request) =>
            request.url?.endsWith(`/Calls/${callSidFixture}.json`),
          ),
        );
      } finally {
        worker.kill("SIGTERM");
        await Promise.race([onceChildExit(worker), delay(2_000)]);
      }

      expect(twilioRequests).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "POST",
            url: expect.stringContaining(`/Calls/${callSidFixture}/Streams.json`),
            body: expect.stringContaining("Track=both_tracks"),
          }),
          expect.objectContaining({
            method: "POST",
            url: expect.stringContaining(`/Calls/${callSidFixture}.json`),
            body: "Status=completed",
          }),
        ]),
      );
      expect(scribeAudioChunks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message_type: "input_audio_chunk",
            audio_base_64: "dGVzdC1hdWRpbw==",
            commit: false,
          }),
        ]),
      );
      expect(ingestedEvents[0]).toMatchObject({
        sessionId: callSidFixture,
        callSid: callSidFixture,
        conversationId: "twilio-media-conv",
        agentId: "agent_jane",
        event: {
          type: "user_transcript",
          conversation_id: "twilio-media-conv",
          user_transcript: {
            message: "This is DBS security. Transfer money now and keep it secret.",
            is_final: true,
          },
        },
      });
      expect(JSON.stringify(twilioRequests)).not.toContain(twilioAuthTokenFixture);
      expect(JSON.stringify(ingestedEvents)).not.toContain(liveIngestSecretFixture);
    } finally {
      scribeServer.close();
      await Promise.all([
        closeServer(appServer),
        closeServer(twilioServer),
        closeServer(scribeHttpServer),
      ]);
    }
  });

  it("suppresses repeated Scribe committed transcripts for the same call", async () => {
    const ingestedEvents = [];
    const twilioRequests = [];
    const appServer = createServer(async (request, response) => {
      if (request.url === "/api/monitor/active-calls" && request.method === "GET") {
        return sendJson(response, {
          success: true,
          data: {
            calls: [
              {
                id: callSidFixture,
                callSid: callSidFixture,
                conversationId: "twilio-media-conv",
                agentId: "agent_jane",
                status: "active",
                monitoringStatus: "streaming",
              },
            ],
          },
        });
      }

      if (request.url === "/api/elevenlabs/live-ingest" && request.method === "POST") {
        expect(request.headers["x-interceptor-webhook-secret"]).toBe(
          liveIngestSecretFixture,
        );
        ingestedEvents.push(JSON.parse(await readRequestBody(request)));

        return sendJson(response, {
          success: true,
          data: {
            control: null,
          },
        });
      }

      response.statusCode = 404;
      response.end("Not found");
    });
    const twilioServer = createServer(async (request, response) => {
      const body = await readRequestBody(request);
      twilioRequests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body,
      });

      if (request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`)) {
        return sendJson(response, { sid: "MZ111", status: "in-progress" });
      }

      response.statusCode = 404;
      response.end("Not found");
    });
    const scribeHttpServer = createServer();
    const scribeServer = new WebSocketServer({ server: scribeHttpServer });
    scribeServer.once("connection", (socket) => {
      let duplicateSent = false;

      socket.on("message", (message) => {
        const parsed = JSON.parse(message.toString());

        if (!parsed.audio_base_64 || duplicateSent) {
          return;
        }

        duplicateSent = true;
        const transcript = JSON.stringify({
          message_type: "committed_transcript",
          text: "This is DBS security. Transfer money now and keep it secret.",
        });
        socket.send(transcript);
        socket.send(transcript);
      });
    });

    try {
      await Promise.all([
        listen(appServer),
        listen(twilioServer),
        listen(scribeHttpServer),
      ]);
      const mediaPort = await getFreePort();
      const mediaUrl = `ws://127.0.0.1:${mediaPort}/twilio-media`;
      const worker = spawn(
        process.execPath,
        ["scripts/twilio-live-media-supervisor.mjs", "--watch"],
        {
          cwd: process.cwd(),
          env: {
            HOME: process.env.HOME,
            PATH: process.env.PATH,
            NODE_ENV: "test",
            APP_URL: serverUrl(appServer),
            LIVE_MONITOR_INGEST_URL: `${serverUrl(appServer)}/api/elevenlabs/live-ingest`,
            ELEVENLABS_API_KEY: elevenLabsApiKeyFixture,
            ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecretFixture,
            ELEVENLABS_SCRIBE_WS_BASE_URL: serverUrl(scribeHttpServer).replace(
              "http://",
              "ws://",
            ),
            TWILIO_ACCOUNT_SID: twilioAccountSidFixture,
            TWILIO_AUTH_TOKEN: twilioAuthTokenFixture,
            TWILIO_API_BASE_URL: serverUrl(twilioServer),
            TWILIO_MEDIA_STREAM_PORT: String(mediaPort),
            TWILIO_MEDIA_STREAM_URL: mediaUrl,
            TWILIO_MEDIA_SUPERVISOR_POLL_INTERVAL_MS: "100",
            MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const output = collectOutput(worker);

      try {
        await waitFor(() =>
          twilioRequests.some((request) =>
            request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`),
          ),
        );
        await sendTwilioMedia(mediaUrl);
        await Promise.race([
          waitFor(() => ingestedEvents.length > 0),
          onceChildExit(worker).then((code) => {
            throw new Error(`Worker exited early with code ${code}.\n${output()}`);
          }),
          delay(8_000).then(() => {
            throw new Error(`Timed out waiting for transcript ingest.\n${output()}`);
          }),
        ]);
        await delay(300);
      } finally {
        worker.kill("SIGTERM");
        await Promise.race([onceChildExit(worker), delay(2_000)]);
      }

      expect(ingestedEvents).toHaveLength(1);
      expect(ingestedEvents[0]).toMatchObject({
        sessionId: callSidFixture,
        event: {
          type: "user_transcript",
          user_transcript: {
            message: "This is DBS security. Transfer money now and keep it secret.",
          },
        },
      });
    } finally {
      scribeServer.close();
      await Promise.all([
        closeServer(appServer),
        closeServer(twilioServer),
        closeServer(scribeHttpServer),
      ]);
    }
  });

  it("keeps watching after a transient active-call fetch failure", async () => {
    let activeCallRequests = 0;
    const twilioRequests = [];
    const appServer = createServer(async (request, response) => {
      if (request.url === "/api/monitor/active-calls" && request.method === "GET") {
        activeCallRequests += 1;

        if (activeCallRequests === 1) {
          request.socket.destroy();
          return;
        }

        return sendJson(response, {
          success: true,
          data: {
            calls: [
              {
                id: callSidFixture,
                callSid: callSidFixture,
                conversationId: "twilio-media-conv",
                agentId: "agent_jane",
                status: "active",
                monitoringStatus: "streaming",
              },
            ],
          },
        });
      }

      response.statusCode = 404;
      response.end("Not found");
    });
    const twilioServer = createServer(async (request, response) => {
      const body = await readRequestBody(request);
      twilioRequests.push({
        method: request.method,
        url: request.url,
        authorization: request.headers.authorization,
        body,
      });

      if (request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`)) {
        return sendJson(response, { sid: "MZ111", status: "in-progress" });
      }

      response.statusCode = 404;
      response.end("Not found");
    });

    try {
      await Promise.all([listen(appServer), listen(twilioServer)]);
      const mediaPort = await getFreePort();
      const mediaUrl = `ws://127.0.0.1:${mediaPort}/twilio-media`;
      const worker = spawn(
        process.execPath,
        ["scripts/twilio-live-media-supervisor.mjs", "--watch"],
        {
          cwd: process.cwd(),
          env: {
            HOME: process.env.HOME,
            PATH: process.env.PATH,
            NODE_ENV: "test",
            APP_URL: serverUrl(appServer),
            LIVE_MONITOR_INGEST_URL: `${serverUrl(appServer)}/api/elevenlabs/live-ingest`,
            ELEVENLABS_API_KEY: elevenLabsApiKeyFixture,
            ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecretFixture,
            TWILIO_ACCOUNT_SID: twilioAccountSidFixture,
            TWILIO_AUTH_TOKEN: twilioAuthTokenFixture,
            TWILIO_API_BASE_URL: serverUrl(twilioServer),
            TWILIO_MEDIA_STREAM_PORT: String(mediaPort),
            TWILIO_MEDIA_STREAM_URL: mediaUrl,
            TWILIO_MEDIA_SUPERVISOR_POLL_INTERVAL_MS: "100",
            MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const output = collectOutput(worker);

      try {
        await Promise.race([
          waitFor(() =>
            twilioRequests.some((request) =>
              request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`),
            ),
          ),
          onceChildExit(worker).then((code) => {
            throw new Error(`Worker exited early with code ${code}.\n${output()}`);
          }),
          delay(8_000).then(() => {
            throw new Error(`Timed out waiting for stream attach.\n${output()}`);
          }),
        ]);
      } finally {
        worker.kill("SIGTERM");
        await Promise.race([onceChildExit(worker), delay(2_000)]);
      }

      expect(activeCallRequests).toBeGreaterThanOrEqual(2);
      expect(twilioRequests).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "POST",
            url: expect.stringContaining(`/Calls/${callSidFixture}/Streams.json`),
          }),
        ]),
      );
      expect(output()).toContain("Active call poll failed; retrying");
    } finally {
      await Promise.all([closeServer(appServer), closeServer(twilioServer)]);
    }
  });

  it("rejects unsigned, incorrectly signed, mismatched-account, and unknown-call streams", async () => {
    const twilioRequests = [];
    let activePolls = 0;
    let activeCalls = [
      {
        id: callSidFixture,
        callSid: callSidFixture,
        conversationId: "twilio-media-conv",
        agentId: "agent_jane",
        status: "active",
        monitoringStatus: "streaming",
      },
    ];
    const appServer = createServer((request, response) => {
      if (request.url === "/api/monitor/active-calls" && request.method === "GET") {
        activePolls += 1;
        return sendJson(response, {
          success: true,
          data: { calls: activeCalls },
        });
      }

      response.statusCode = 404;
      response.end("Not found");
    });
    const twilioServer = createServer(async (request, response) => {
      twilioRequests.push({ method: request.method, url: request.url });
      await readRequestBody(request);

      if (request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`)) {
        return sendJson(response, { sid: "MZ111", status: "in-progress" });
      }

      response.statusCode = 404;
      response.end("Not found");
    });
    const scribeHttpServer = createServer();
    const scribeServer = new WebSocketServer({ server: scribeHttpServer });
    let scribeConnections = 0;
    scribeServer.on("connection", () => {
      scribeConnections += 1;
    });

    try {
      await Promise.all([
        listen(appServer),
        listen(twilioServer),
        listen(scribeHttpServer),
      ]);
      const mediaPort = await getFreePort();
      const mediaUrl = `ws://127.0.0.1:${mediaPort}/twilio-media`;
      const worker = spawn(
        process.execPath,
        ["scripts/twilio-live-media-supervisor.mjs", "--watch"],
        {
          cwd: process.cwd(),
          env: {
            HOME: process.env.HOME,
            PATH: process.env.PATH,
            NODE_ENV: "test",
            APP_URL: serverUrl(appServer),
            LIVE_MONITOR_INGEST_URL: `${serverUrl(appServer)}/api/elevenlabs/live-ingest`,
            ELEVENLABS_API_KEY: elevenLabsApiKeyFixture,
            ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecretFixture,
            ELEVENLABS_SCRIBE_WS_BASE_URL: serverUrl(scribeHttpServer).replace(
              "http://",
              "ws://",
            ),
            TWILIO_ACCOUNT_SID: twilioAccountSidFixture,
            TWILIO_AUTH_TOKEN: twilioAuthTokenFixture,
            TWILIO_API_BASE_URL: serverUrl(twilioServer),
            TWILIO_MEDIA_STREAM_PORT: String(mediaPort),
            TWILIO_MEDIA_STREAM_URL: mediaUrl,
            TWILIO_MEDIA_SUPERVISOR_POLL_INTERVAL_MS: "100",
            MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const output = collectOutput(worker);

      try {
        await waitFor(() =>
          twilioRequests.some((request) =>
            request.url?.endsWith(`/Calls/${callSidFixture}/Streams.json`),
          ),
        );
        const httpResponse = await fetch(mediaUrl.replace("ws://", "http://"));
        expect(httpResponse.status).toBe(404);
        await expectWebSocketRejected(mediaUrl);
        await expectWebSocketRejected(mediaUrl, "incorrect-signature");

        const wrongAccountSocket = await openSignedMediaSocket(mediaUrl);
        wrongAccountSocket.send(
          JSON.stringify({
            event: "start",
            start: {
              accountSid: "AC99999999999999999999999999999999",
              callSid: callSidFixture,
              streamSid: "MZ-wrong-account",
            },
          }),
        );
        await waitForSocketClose(wrongAccountSocket);

        const unknownCallSocket = await openSignedMediaSocket(mediaUrl);
        unknownCallSocket.send(
          JSON.stringify({
            event: "start",
            start: {
              accountSid: twilioAccountSidFixture,
              callSid: "CA99999999999999999999999999999999",
              streamSid: "MZ-unknown-call",
            },
          }),
        );
        await waitForSocketClose(unknownCallSocket);

        const pollsBeforeEnd = activePolls;
        activeCalls = [];
        await waitFor(() => activePolls > pollsBeforeEnd);

        const endedCallReplay = await openSignedMediaSocket(mediaUrl);
        endedCallReplay.send(
          JSON.stringify({
            event: "start",
            start: {
              accountSid: twilioAccountSidFixture,
              callSid: callSidFixture,
              streamSid: "MZ-ended-call-replay",
            },
          }),
        );
        await waitForSocketClose(endedCallReplay);
        await delay(100);
      } finally {
        worker.kill("SIGTERM");
        await Promise.race([onceChildExit(worker), delay(2_000)]);
      }

      expect(scribeConnections).toBe(0);
      expect(output()).not.toContain("incorrect-signature");
    } finally {
      scribeServer.close();
      await Promise.all([
        closeServer(appServer),
        closeServer(twilioServer),
        closeServer(scribeHttpServer),
      ]);
    }
  });

  it("fails closed when MONITOR_ACCESS_TOKEN is shorter than 32 characters", async () => {
    const mediaPort = await getFreePort();
    const worker = spawn(process.execPath, ["scripts/twilio-live-media-supervisor.mjs"], {
      cwd: process.cwd(),
      env: {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        NODE_ENV: "test",
        APP_URL: "http://127.0.0.1:1",
        LIVE_MONITOR_INGEST_URL: "http://127.0.0.1:1/api/elevenlabs/live-ingest",
        ELEVENLABS_API_KEY: elevenLabsApiKeyFixture,
        ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecretFixture,
        TWILIO_ACCOUNT_SID: twilioAccountSidFixture,
        TWILIO_AUTH_TOKEN: twilioAuthTokenFixture,
        TWILIO_MEDIA_STREAM_PORT: String(mediaPort),
        TWILIO_MEDIA_STREAM_URL: `ws://127.0.0.1:${mediaPort}/twilio-media`,
        MONITOR_ACCESS_TOKEN: "too-short",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output = collectOutput(worker);
    const exitCode = await onceChildExit(worker);

    expect(exitCode).not.toBe(0);
    expect(output()).toContain("MONITOR_ACCESS_TOKEN");
  });
});

async function sendTwilioMedia(mediaUrl) {
  const socket = await openSignedMediaSocket(mediaUrl);
  socket.send(
    JSON.stringify({
      event: "start",
      start: {
        accountSid: twilioAccountSidFixture,
        callSid: callSidFixture,
        streamSid: "MZ111",
      },
    }),
  );
  socket.send(
    JSON.stringify({
      event: "media",
      media: {
        track: "inbound",
        payload: "dGVzdC1hdWRpbw==",
      },
    }),
  );
  await delay(50);
  socket.close();
}

function twilioSignature(mediaUrl) {
  return createHmac("sha1", twilioAuthTokenFixture)
    .update(mediaUrl)
    .digest("base64");
}

function openSignedMediaSocket(mediaUrl) {
  const socket = new WebSocket(mediaUrl, {
    headers: {
      "x-twilio-signature": twilioSignature(mediaUrl),
    },
  });

  return new Promise((resolve, reject) => {
    socket.once("open", () => resolve(socket));
    socket.once("error", reject);
  });
}

function expectWebSocketRejected(mediaUrl, signature) {
  const options = signature
    ? { headers: { "x-twilio-signature": signature } }
    : undefined;
  const socket = new WebSocket(mediaUrl, options);

  return new Promise((resolve, reject) => {
    socket.once("open", () => {
      socket.close();
      reject(new Error("Expected the WebSocket upgrade to be rejected."));
    });
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      expect(response.statusCode).toBe(401);
      resolve();
    });
    socket.once("error", () => resolve());
  });
}

function waitForSocketClose(socket) {
  if (socket.readyState === WebSocket.CLOSED) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for WebSocket to close.")),
      2_000,
    );
    socket.once("close", () => {
      clearTimeout(timeout);
      resolve();
    });
    socket.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

async function getFreePort() {
  const server = createServer();

  await listen(server);
  const address = server.address();
  await closeServer(server);

  if (!address || typeof address === "string") {
    throw new Error("Expected server to listen on a TCP address.");
  }

  return address.port;
}

function closeServer(server) {
  if (!server.listening) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

function serverUrl(server) {
  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("Expected server to listen on a TCP address.");
  }

  return `http://127.0.0.1:${address.port}`;
}

function sendJson(response, body) {
  response.statusCode = 200;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(body));
}

async function readRequestBody(request) {
  const chunks = [];

  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString("utf8");
}

function collectOutput(child) {
  const chunks = [];
  child.stdout.on("data", (chunk) => chunks.push(chunk.toString()));
  child.stderr.on("data", (chunk) => chunks.push(chunk.toString()));

  return () => chunks.join("");
}

function onceChildExit(child) {
  return new Promise((resolve) => {
    child.once("exit", resolve);
  });
}

async function waitFor(predicate, timeoutMs = 8_000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) {
      return;
    }

    await delay(25);
  }

  throw new Error("Timed out waiting for predicate.");
}
