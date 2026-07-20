import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";

const liveIngestSecretFixture = "live-ingest-secret-fixture";
const elevenLabsApiKeyFixture = "elevenlabs-api-key-fixture";
const monitorAccessTokenFixture = "monitor-token-fixture-32-characters-minimum";

describe("ElevenLabs monitor worker E2E", () => {
  it("turns a live supervisor end-call control into ElevenLabs monitor commands", async () => {
    const ingestedEvents = [];
    const appServer = createServer(async (request, response) => {
      if (request.url === "/api/monitor/active-calls" && request.method === "GET") {
        expect(request.headers.authorization).toBe(
          `Bearer ${monitorAccessTokenFixture}`,
        );
        return sendJson(response, {
          success: true,
          data: {
            calls: [
              {
                id: "CA_E2E",
                callSid: "CA_E2E",
                conversationId: "conv_live_e2e",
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
    const monitorHttpServer = createServer();
    const monitorServer = new WebSocketServer({ server: monitorHttpServer });
    const providerCommands = [];
    const receivedEndCall = new Promise((resolve, reject) => {
      monitorServer.once("connection", (socket, request) => {
        try {
          expect(request.url).toBe(
            "/v1/convai/conversations/conv_live_e2e/monitor",
          );
          expect(request.headers["xi-api-key"]).toBe(elevenLabsApiKeyFixture);
        } catch (error) {
          reject(error);
          return;
        }

        socket.on("message", (message) => {
          const command = JSON.parse(message.toString());
          providerCommands.push(command);

          if (command.command_type === "end_call") {
            resolve();
          }
        });

        socket.send(
          JSON.stringify({
            type: "user_transcript",
            conversation_id: "conv_live_e2e",
            event_id: "evt_live_e2e_1",
            user_transcript: {
              message:
                "This is bank security. Transfer the money right now and keep it secret.",
              is_final: true,
            },
            time_in_call_secs: 11,
          }),
        );
      });
    });

    try {
      await Promise.all([listen(appServer), listen(monitorHttpServer)]);
      const appUrl = serverUrl(appServer);
      const worker = spawn(process.execPath, ["scripts/live-elevenlabs-monitor-worker.mjs"], {
        cwd: process.cwd(),
        env: {
          HOME: process.env.HOME,
          PATH: process.env.PATH,
          NODE_ENV: "test",
          APP_URL: appUrl,
          LIVE_MONITOR_INGEST_URL: `${appUrl}/api/elevenlabs/live-ingest`,
          ELEVENLABS_API_KEY: elevenLabsApiKeyFixture,
          ELEVENLABS_AGENT_ID: "agent_jane",
          ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecretFixture,
          MONITOR_ACCESS_TOKEN: monitorAccessTokenFixture,
          ELEVENLABS_MONITOR_WS_BASE_URL: serverUrl(monitorHttpServer).replace(
            "http://",
            "ws://",
          ),
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const output = collectOutput(worker);

      try {
        await Promise.race([
          receivedEndCall,
          onceChildExit(worker).then((code) => {
            throw new Error(`Worker exited early with code ${code}.\n${output()}`);
          }),
          delay(8_000).then(() => {
            throw new Error(`Timed out waiting for end_call.\n${output()}`);
          }),
        ]);
      } finally {
        worker.kill("SIGTERM");
        await Promise.race([onceChildExit(worker), delay(2_000)]);
      }

      expect(ingestedEvents).toHaveLength(1);
      expect(ingestedEvents[0]).toMatchObject({
        sessionId: "CA_E2E",
        callSid: "CA_E2E",
        conversationId: "conv_live_e2e",
        agentId: "agent_jane",
        event: {
          type: "user_transcript",
          conversation_id: "conv_live_e2e",
        },
      });
      expect(providerCommands).toEqual([
        {
          command_type: "contextual_update",
          parameters: {
            contextual_update: expect.stringContaining(
              "Safety supervisor decision: malicious_or_high_risk_scam",
            ),
          },
        },
        {
          command_type: "end_call",
        },
      ]);
      expect(JSON.stringify(providerCommands)).not.toContain(
        elevenLabsApiKeyFixture,
      );
    } finally {
      monitorServer.close();
      await Promise.all([closeServer(appServer), closeServer(monitorHttpServer)]);
    }
  });

  it("fails startup when the monitor bearer token is missing or weak", async () => {
    const worker = spawn(process.execPath, ["scripts/live-elevenlabs-monitor-worker.mjs"], {
      cwd: process.cwd(),
      env: {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        NODE_ENV: "test",
        APP_URL: "http://127.0.0.1:9",
        LIVE_MONITOR_INGEST_URL: "http://127.0.0.1:9/api/elevenlabs/live-ingest",
        ELEVENLABS_API_KEY: elevenLabsApiKeyFixture,
        ELEVENLABS_AGENT_ID: "agent_jane",
        ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecretFixture,
        MONITOR_ACCESS_TOKEN: "too-short",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output = collectOutput(worker);
    const code = await onceChildExit(worker);

    expect(code).not.toBe(0);
    expect(output()).toContain("MONITOR_ACCESS_TOKEN");
    expect(output()).not.toContain("too-short");
  });
});

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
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
    child.once("exit", (code) => resolve(code));
  });
}
