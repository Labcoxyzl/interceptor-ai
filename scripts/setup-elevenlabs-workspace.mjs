#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";

const envPath = ".env.local";
const agentConfigPath = "config/elevenlabs/jane-agent.json";
const supervisorToolConfigPath = "config/elevenlabs/supervisor-check-tool.json";
const apiBaseUrl = "https://api.elevenlabs.io/v1";
const args = new Set(process.argv.slice(2));

const env = loadEnv();
const appUrl = readRequiredAppUrl(env);
const postCallWebhookUrl = `${appUrl.replace(/\/$/, "")}/api/elevenlabs/post-call`;
const twilioInitWebhookUrl = `${appUrl.replace(/\/$/, "")}/api/elevenlabs/twilio-init`;
const liveMonitorIngestUrl = `${appUrl.replace(/\/$/, "")}/api/elevenlabs/live-ingest`;
const supervisorToolUrl = `${appUrl.replace(/\/$/, "")}/api/elevenlabs/supervisor-check`;
const twilioInitSecret =
  env.ELEVENLABS_TWILIO_INIT_SECRET || randomSecret("twilio-init");
const liveIngestSecret =
  env.ELEVENLABS_LIVE_INGEST_SECRET || randomSecret("live-ingest");
const supervisorToolSecret =
  env.ELEVENLABS_SUPERVISOR_TOOL_SECRET || randomSecret("supervisor-tool");
const monitorAccessToken =
  env.MONITOR_ACCESS_TOKEN?.trim().length >= 43
    ? env.MONITOR_ACCESS_TOKEN.trim()
    : randomSecret("monitor-access");
const syncVercel = args.has("--sync-vercel");
const forceCreateAgent = args.has("--create-agent");
const sharedVoiceImports = new Map([
  [
    "SEWXl8lPSO01tdGbWECX",
    {
      publicOwnerId: "74b18cc9456d3986a1a272480e6204db7654a90181063bb526444671a1c646eb",
      name: "Cynthia",
    },
  ],
]);

const requiredEnv = [
  "ELEVENLABS_API_KEY",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_PHONE_NUMBER",
];

for (const key of requiredEnv) {
  if (!env[key]) {
    throw new Error(`${key} is required in ${envPath} or the process environment.`);
  }
}

const redactedValues = [
  env.ELEVENLABS_API_KEY,
  env.TWILIO_ACCOUNT_SID,
  env.TWILIO_AUTH_TOKEN,
  env.ELEVENLABS_WEBHOOK_SECRET,
  twilioInitSecret,
  liveIngestSecret,
  supervisorToolSecret,
  monitorAccessToken,
].filter(Boolean);

const agentPayload = JSON.parse(fs.readFileSync(agentConfigPath, "utf8"));
const supervisorToolPayload = JSON.parse(
  fs.readFileSync(supervisorToolConfigPath, "utf8"),
);

async function setupWorkspace() {
  await ensureConfiguredVoiceAvailable();

  const supervisorTool = await ensureSupervisorTool();
  const agent = await ensureAgent(supervisorTool.tool_id);
  const phone = await ensureTwilioPhoneNumber(agent.agent_id);
  const twilioStatusCallback = await ensureTwilioStatusCallback();
  const webhook = await ensurePostCallWebhook();

  await updateConvAiSettings(webhook.webhook_id);

  const envUpdates = {
    ELEVENLABS_AGENT_ID: agent.agent_id,
    ELEVENLABS_BRANCH_ID: agent.branch_id ?? "",
    ELEVENLABS_WEBHOOK_SECRET: webhook.webhook_secret ?? env.ELEVENLABS_WEBHOOK_SECRET,
    ELEVENLABS_TWILIO_INIT_SECRET: twilioInitSecret,
    ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecret,
    ELEVENLABS_SUPERVISOR_TOOL_ID: supervisorTool.tool_id,
    ELEVENLABS_SUPERVISOR_TOOL_SECRET: supervisorToolSecret,
    ELEVENLABS_SUPERVISOR_TOOL_URL: supervisorToolUrl,
    LIVE_MONITOR_INGEST_URL: liveMonitorIngestUrl,
    MONITOR_ACCESS_TOKEN: monitorAccessToken,
    APP_URL: appUrl,
  };

  updateEnvFile(envUpdates);

  if (syncVercel) {
    syncVercelEnv({
      ELEVENLABS_API_KEY: env.ELEVENLABS_API_KEY,
      ELEVENLABS_AGENT_ID: agent.agent_id,
      ELEVENLABS_BRANCH_ID: agent.branch_id ?? "",
      ELEVENLABS_WEBHOOK_SECRET: envUpdates.ELEVENLABS_WEBHOOK_SECRET,
      ELEVENLABS_TWILIO_INIT_SECRET: twilioInitSecret,
      ELEVENLABS_LIVE_INGEST_SECRET: liveIngestSecret,
      ELEVENLABS_SUPERVISOR_TOOL_SECRET: supervisorToolSecret,
      ELEVENLABS_SUPERVISOR_TOOL_URL: supervisorToolUrl,
      LIVE_MONITOR_INGEST_URL: liveMonitorIngestUrl,
      MONITOR_ACCESS_TOKEN: monitorAccessToken,
      TELEGRAM_ALLOWED_CHAT_IDS: env.TELEGRAM_ALLOWED_CHAT_IDS,
      TWILIO_ACCOUNT_SID: env.TWILIO_ACCOUNT_SID,
      TWILIO_AUTH_TOKEN: env.TWILIO_AUTH_TOKEN,
      TWILIO_PHONE_NUMBER: env.TWILIO_PHONE_NUMBER,
      APP_URL: appUrl,
    });
  }

  return {
    agent: {
      agent_id: agent.agent_id,
      name: agent.name,
      branch_id: agent.branch_id || null,
      created: agent.created,
    },
    supervisor_check_tool: {
      tool_id: supervisorTool.tool_id,
      webhook_url: supervisorToolUrl,
      created: supervisorTool.created,
      secret_written_to_env_local: Boolean(supervisorToolSecret),
      vercel_synced: syncVercel,
    },
    phone_number: {
      phone_number_id: phone.phone_number_id,
      phone_number_suffix: env.TWILIO_PHONE_NUMBER.slice(-4),
      imported: phone.imported,
      assigned_agent_id: agent.agent_id,
    },
    twilio_status_callback: twilioStatusCallback,
    post_call_webhook: {
      webhook_id: webhook.webhook_id,
      webhook_url: postCallWebhookUrl,
      created: webhook.created,
      secret_written_to_env_local: Boolean(envUpdates.ELEVENLABS_WEBHOOK_SECRET),
      vercel_synced: syncVercel,
    },
    twilio_init_webhook: {
      webhook_url: twilioInitWebhookUrl,
      secret_written_to_env_local: Boolean(twilioInitSecret),
      vercel_synced: syncVercel,
    },
  };
}

async function ensureConfiguredVoiceAvailable() {
  const voiceId = agentPayload.conversation_config?.tts?.voice_id;

  if (!voiceId) {
    return;
  }

  const voices = await elevenLabsFetch("/voices");
  const currentVoices = Array.isArray(voices) ? voices : voices.voices ?? [];

  if (currentVoices.some((voice) => voice.voice_id === voiceId)) {
    return;
  }

  const sharedVoice = sharedVoiceImports.get(voiceId);

  if (!sharedVoice) {
    throw new Error(
      `Configured voice ${voiceId} is not available in this ElevenLabs workspace.`,
    );
  }

  await elevenLabsFetch(
    `/voices/add/${encodeURIComponent(sharedVoice.publicOwnerId)}/${encodeURIComponent(voiceId)}`,
    {
      method: "POST",
      body: {
        new_name: sharedVoice.name,
        bookmarked: true,
      },
    },
  );
}

async function ensureTwilioStatusCallback() {
  const phoneNumber = await findTwilioIncomingPhoneNumber();
  const statusCallbackUrl = `${appUrl.replace(/\/$/, "")}/api/twilio/status`;
  const params = new URLSearchParams({
    StatusCallback: statusCallbackUrl,
    StatusCallbackMethod: "POST",
  });
  const updated = await twilioFetch(
    `/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/IncomingPhoneNumbers/${encodeURIComponent(phoneNumber.sid)}.json`,
    {
      method: "POST",
      body: params,
    },
  );

  return {
    phone_number_sid_suffix: String(updated.sid ?? phoneNumber.sid).slice(-6),
    status_callback_url: updated.status_callback ?? statusCallbackUrl,
    voice_url_host: updated.voice_url ? new URL(updated.voice_url).host : null,
  };
}

async function findTwilioIncomingPhoneNumber() {
  const url =
    `/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}` +
    `/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(env.TWILIO_PHONE_NUMBER)}`;
  const response = await twilioFetch(url);
  const phoneNumber = response.incoming_phone_numbers?.[0];

  if (!phoneNumber?.sid) {
    throw new Error("Twilio phone number was not found in the configured account.");
  }

  return phoneNumber;
}

async function ensureAgent(supervisorToolId) {
  if (env.ELEVENLABS_AGENT_ID && !forceCreateAgent) {
    const existing = await updateAgentConfiguration(
      env.ELEVENLABS_AGENT_ID,
      supervisorToolId,
    );

    return {
      agent_id: existing.agent_id,
      name: existing.name,
      branch_id: existing.main_branch_id ?? existing.branch_id ?? "",
      created: false,
    };
  }

  const created = await writeAgentWithMonitoringFallback("/convai/agents/create", {
    method: "POST",
  }, supervisorToolId);
  const agent = await elevenLabsFetch(
    `/convai/agents/${encodeURIComponent(created.agent_id)}`,
  );

  return {
    agent_id: created.agent_id,
    name: agent.name,
    branch_id: agent.main_branch_id ?? agent.branch_id ?? "",
    created: true,
  };
}

async function updateAgentConfiguration(agentId, supervisorToolId) {
  return writeAgentWithMonitoringFallback(`/convai/agents/${encodeURIComponent(agentId)}`, {
    method: "PATCH",
  }, supervisorToolId);
}

async function writeAgentWithMonitoringFallback(path, options, supervisorToolId) {
  const payload = agentPayloadWithSupervisorTool(supervisorToolId);

  try {
    return await elevenLabsFetch(path, {
      ...options,
      body: buildAgentWriteBody(payload, options.method),
    });
  } catch (error) {
    if (!isMonitoringEntitlementError(error)) {
      throw error;
    }

    console.warn(
      [
        "ElevenLabs real-time monitoring is not enabled for this workspace.",
        "Retrying agent sync with native monitoring disabled so Twilio init",
        "and post-call webhooks can still be configured.",
      ].join(" "),
    );

    return elevenLabsFetch(path, {
      ...options,
      body: buildAgentWriteBody(
        agentPayloadWithoutNativeMonitoring(payload),
        options.method,
      ),
    });
  }
}

async function ensureSupervisorTool() {
  const toolConfig = supervisorToolConfigWithRuntimeValues();

  if (env.ELEVENLABS_SUPERVISOR_TOOL_ID) {
    try {
      const updated = await updateSupervisorTool(
        env.ELEVENLABS_SUPERVISOR_TOOL_ID,
        toolConfig,
      );

      return {
        tool_id: readToolId(updated) ?? env.ELEVENLABS_SUPERVISOR_TOOL_ID,
        created: false,
      };
    } catch (error) {
      if (!(error instanceof ElevenLabsApiError) || error.status !== 404) {
        throw error;
      }
    }
  }

  const existing = await findSupervisorTool();
  const existingToolId = readToolId(existing);

  if (existingToolId) {
    await updateSupervisorTool(existingToolId, toolConfig);

    return {
      tool_id: existingToolId,
      created: false,
    };
  }

  const created = await createSupervisorTool(toolConfig);
  const toolId = readToolId(created);

  if (!toolId) {
    throw new Error("ElevenLabs did not return an id for supervisor_check.");
  }

  return {
    tool_id: toolId,
    created: true,
  };
}

async function findSupervisorTool() {
  const list = await elevenLabsFetch("/convai/tools");
  const tools = Array.isArray(list) ? list : list.tools ?? list.data ?? [];

  return tools.find(
    (tool) =>
      tool?.tool_config?.name === supervisorToolPayload.name ||
      tool?.name === supervisorToolPayload.name,
  );
}

async function createSupervisorTool(toolConfig) {
  return elevenLabsFetch("/convai/tools", {
    method: "POST",
    body: {
      tool_config: toolConfig,
    },
  });
}

async function updateSupervisorTool(toolId, toolConfig) {
  return elevenLabsFetch(`/convai/tools/${encodeURIComponent(toolId)}`, {
    method: "PATCH",
    body: {
      tool_config: toolConfig,
    },
  });
}

function readToolId(tool) {
  return tool?.id ?? tool?.tool_id ?? null;
}

function buildAgentWriteBody(payload, method) {
  return {
    name: payload.name ?? "Jane",
    conversation_config: payload.conversation_config,
    platform_settings: payload.platform_settings,
    workflow: payload.workflow,
    tags: payload.tags,
    version_description:
      method === "PATCH" ? "Sync Jane agent configuration from repo" : undefined,
  };
}

function agentPayloadWithSupervisorTool() {
  const payload = JSON.parse(JSON.stringify(agentPayload));
  const prompt = payload.conversation_config?.agent?.prompt;

  if (prompt) {
    delete prompt.tools;
    prompt.tool_ids = [];
  }

  return payload;
}

function supervisorToolConfigWithRuntimeValues() {
  const toolConfig = JSON.parse(JSON.stringify(supervisorToolPayload));

  toolConfig.api_schema ??= {};
  toolConfig.api_schema.url = supervisorToolUrl;
  toolConfig.api_schema.request_headers ??= {};
  toolConfig.api_schema.request_headers["x-interceptor-webhook-secret"] =
    supervisorToolSecret;

  return toolConfig;
}

function agentPayloadWithoutNativeMonitoring(payload) {
  const nextPayload = JSON.parse(JSON.stringify(payload));
  const conversation = nextPayload.conversation_config?.conversation;

  if (conversation) {
    conversation.monitoring_enabled = false;
    conversation.monitoring_events = [];
  }

  return nextPayload;
}

function isMonitoringEntitlementError(error) {
  return (
    error instanceof ElevenLabsApiError &&
    /monitoring_enterprise_only|realtime-monitoring|enterprise-only|feature_not_available/i.test(
      JSON.stringify(error.body),
    )
  );
}

async function ensureTwilioPhoneNumber(agentId) {
  const list = await elevenLabsFetch("/convai/phone-numbers?provider=twilio");
  const phoneNumbers = Array.isArray(list) ? list : list.phone_numbers ?? [];
  const existing = phoneNumbers.find(
    (phoneNumber) => phoneNumber.phone_number === env.TWILIO_PHONE_NUMBER,
  );
  let phoneNumberId = existing?.phone_number_id;
  let imported = false;

  if (!phoneNumberId) {
    const created = await elevenLabsFetch("/convai/phone-numbers", {
      method: "POST",
      body: {
        phone_number: env.TWILIO_PHONE_NUMBER,
        label: "Interceptor Jane",
        provider: "twilio",
        sid: env.TWILIO_ACCOUNT_SID,
        token: env.TWILIO_AUTH_TOKEN,
      },
    });

    phoneNumberId = created.phone_number_id;
    imported = true;
  }

  if (!phoneNumberId) {
    throw new Error("ElevenLabs did not return a phone_number_id for the Twilio number.");
  }

  await elevenLabsFetch(`/convai/phone-numbers/${encodeURIComponent(phoneNumberId)}`, {
    method: "PATCH",
    body: {
      agent_id: agentId,
      label: "Interceptor Jane",
    },
  });

  return {
    phone_number_id: phoneNumberId,
    imported,
  };
}

async function ensurePostCallWebhook() {
  let webhooks;

  try {
    webhooks = await elevenLabsFetch("/workspace/webhooks?include_usages=true");
  } catch (error) {
    if (
      error instanceof ElevenLabsApiError &&
      /webhooks_write|permission/i.test(JSON.stringify(error.body))
    ) {
      throw new Error(
        [
          "ELEVENLABS_API_KEY lacks workspace webhook permission.",
          "Create/use an ElevenLabs API key with webhooks_write, or create the HMAC webhook in the dashboard, then rerun this script.",
          `Webhook URL: ${postCallWebhookUrl}`,
        ].join(" "),
      );
    }

    throw error;
  }

  const existing = (webhooks.webhooks ?? []).find(
    (webhook) => webhook.webhook_url === postCallWebhookUrl,
  );

  if (existing?.webhook_id) {
    if (!env.ELEVENLABS_WEBHOOK_SECRET) {
      throw new Error(
        "Existing ElevenLabs webhook found, but ELEVENLABS_WEBHOOK_SECRET is not set. Existing webhook secrets are only shown at creation time.",
      );
    }

    await elevenLabsFetch(`/workspace/webhooks/${encodeURIComponent(existing.webhook_id)}`, {
      method: "PATCH",
      body: {
        is_disabled: false,
        name: existing.name || "Interceptor post-call Telegram bridge",
        retry_enabled: true,
      },
    });

    return {
      webhook_id: existing.webhook_id,
      webhook_secret: env.ELEVENLABS_WEBHOOK_SECRET,
      created: false,
    };
  }

  const created = await elevenLabsFetch("/workspace/webhooks", {
    method: "POST",
    body: {
      settings: {
        auth_type: "hmac",
        name: "Interceptor post-call Telegram bridge",
        webhook_url: postCallWebhookUrl,
      },
    },
  });

  if (!created.webhook_id || !created.webhook_secret) {
    throw new Error("ElevenLabs did not return webhook_id and webhook_secret.");
  }

  await elevenLabsFetch(`/workspace/webhooks/${encodeURIComponent(created.webhook_id)}`, {
    method: "PATCH",
    body: {
      is_disabled: false,
      name: "Interceptor post-call Telegram bridge",
      retry_enabled: true,
    },
  });

  return {
    webhook_id: created.webhook_id,
    webhook_secret: created.webhook_secret,
    created: true,
  };
}

async function updateConvAiSettings(webhookId) {
  await elevenLabsFetch("/convai/settings", {
    method: "PATCH",
    body: {
      conversation_initiation_client_data_webhook: {
        url: twilioInitWebhookUrl,
        request_headers: {
          "x-interceptor-webhook-secret": twilioInitSecret,
        },
      },
      webhooks: {
        post_call_webhook_id: webhookId,
        events: ["transcript"],
        transcript_format: "json",
        send_audio: false,
      },
    },
  });
}

async function elevenLabsFetch(path, options = {}) {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    method: options.method ?? "GET",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "xi-api-key": env.ELEVENLABS_API_KEY,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const body = parseJson(text);

  if (!response.ok) {
    throw new ElevenLabsApiError(
      `ElevenLabs API ${options.method ?? "GET"} ${path} failed with ${response.status}: ${redact(JSON.stringify(body))}`,
      response.status,
      body,
    );
  }

  return body;
}

async function twilioFetch(path, options = {}) {
  const response = await fetch(`https://api.twilio.com${path}`, {
    method: options.method ?? "GET",
    headers: {
      accept: "application/json",
      authorization: `Basic ${Buffer.from(
        `${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`,
      ).toString("base64")}`,
      ...(options.body ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    body: options.body,
  });
  const text = await response.text();
  const body = parseJson(text);

  if (!response.ok) {
    throw new Error(`Twilio API ${options.method ?? "GET"} ${path} failed with ${response.status}: ${redact(JSON.stringify(body))}`);
  }

  return body;
}

function readRequiredAppUrl(environment) {
  const configured = (
    environment.APP_URL || environment.NEXT_PUBLIC_APP_URL || ""
  ).trim();

  if (!configured) {
    throw new Error(
      `APP_URL is required in ${envPath} or the process environment.`,
    );
  }

  let url;

  try {
    url = new URL(configured);
  } catch {
    throw new Error("APP_URL must be a valid absolute HTTP(S) URL.");
  }

  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("APP_URL must be a valid absolute HTTP(S) URL.");
  }

  return url.origin;
}

function loadEnv() {
  const loaded = { ...process.env };

  if (!fs.existsSync(envPath)) {
    return loaded;
  }

  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);

    if (match && !loaded[match[1]]) {
      loaded[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
    }
  }

  return loaded;
}

function updateEnvFile(updates) {
  const lines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, "utf8").split(/\r?\n/)
    : [];
  const seen = new Set();
  const next = lines.map((line) => {
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=/);

    if (!match || !(match[1] in updates)) {
      return line;
    }

    seen.add(match[1]);
    return `${match[1]}=${updates[match[1]] ?? ""}`;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!seen.has(key)) {
      next.push(`${key}=${value ?? ""}`);
    }
  }

  while (next.length && next[next.length - 1] === "") {
    next.pop();
  }

  fs.writeFileSync(envPath, `${next.join("\n")}\n`);
  fs.chmodSync(envPath, 0o600);
}

function syncVercelEnv(updates) {
  for (const [key, value] of Object.entries(updates)) {
    if (!value) {
      continue;
    }

    const update = spawnSync("vercel", ["env", "update", key, "production"], {
      input: `${value}\n`,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });

    if (update.status === 0) {
      continue;
    }

    const add = spawnSync("vercel", ["env", "add", key, "production"], {
      input: `${value}\n`,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });

    if (add.status !== 0 && !/already exists/i.test(`${add.stdout}${add.stderr}`)) {
      throw new Error(`Failed to sync ${key} to Vercel: ${redact(add.stderr || add.stdout)}`);
    }
  }
}

function randomSecret(label) {
  return `interceptor-${label}-${randomBytes(32).toString("hex")}`;
}

function parseJson(text) {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text };
  }
}

function redact(text) {
  return redactedValues.reduce(
    (current, value) => current.split(value).join("[redacted]"),
    text,
  );
}

class ElevenLabsApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ElevenLabsApiError";
    this.status = status;
    this.body = body;
  }
}

try {
  const result = await setupWorkspace();
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const message = redact(error instanceof Error ? error.message : String(error));
  console.error(message);
  process.exit(1);
}
