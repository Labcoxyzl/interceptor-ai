import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import process from "node:process";

const DEFAULT_BASE_URL = "http://127.0.0.1:3000";
const DEFAULT_STATE_PATH = ".data/telegram-poller-state.json";

async function main() {
  const env = await readEnvFile(".env.local");
  const botToken = env.TELEGRAM_BOT_TOKEN;
  const webhookSecret = env.TELEGRAM_WEBHOOK_SECRET;
  const baseUrl = env.TELEGRAM_LOCAL_WEBHOOK_BASE_URL || DEFAULT_BASE_URL;
  const statePath = env.TELEGRAM_POLLER_STATE_PATH || DEFAULT_STATE_PATH;
  const watch = process.argv.includes("--watch");

  if (!botToken) {
    throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
  }

  if (!webhookSecret) {
    throw new Error("TELEGRAM_WEBHOOK_SECRET is not configured.");
  }

  do {
    const processed = await pollOnce({ botToken, webhookSecret, baseUrl, statePath });

    if (!watch) {
      console.log(`Processed ${processed} Telegram update(s).`);
      return;
    }

    if (processed > 0) {
      console.log(`Processed ${processed} Telegram update(s).`);
    }

    await sleep(2000);
  } while (watch);
}

async function pollOnce({ botToken, webhookSecret, baseUrl, statePath }) {
  const state = await readState(statePath);
  const updates = await telegramRequest(botToken, "getUpdates", {
    allowed_updates: ["message", "callback_query"],
    limit: 20,
    offset: state.offset,
    timeout: 0,
  });

  let nextOffset = state.offset;
  let processed = 0;

  for (const update of updates.result ?? []) {
    const response = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": webhookSecret,
      },
      body: JSON.stringify(update),
    });
    const reply = await response.json().catch(() => null);

    if (!response.ok) {
      console.error(
        `Local webhook rejected update ${update.update_id}: ${reply?.error?.code ?? response.status}`,
      );
      continue;
    }

    if (reply?.method === "sendMessage") {
      await telegramRequest(botToken, "sendMessage", {
        chat_id: reply.chat_id,
        text: reply.text,
      });
    } else if (reply?.method === "answerCallbackQuery") {
      await telegramRequest(botToken, "answerCallbackQuery", {
        callback_query_id: reply.callback_query_id,
        text: reply.text,
        show_alert: Boolean(reply.show_alert),
      });
    }

    processed += 1;
    nextOffset = Math.max(nextOffset ?? 0, update.update_id + 1);
  }

  if (nextOffset !== state.offset) {
    await writeState(statePath, { offset: nextOffset });
  }

  return processed;
}

async function telegramRequest(botToken, method, body) {
  const response = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);

  if (!response.ok || payload?.ok !== true) {
    throw new Error(`Telegram ${method} failed with status ${response.status}.`);
  }

  return payload;
}

async function readEnvFile(path) {
  const raw = await readFile(path, "utf8").catch(() => "");
  const env = { ...process.env };

  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);

    if (!match) {
      continue;
    }

    const [, key, value] = match;
    env[key] = value.replace(/^['"]|['"]$/g, "");
  }

  return env;
}

async function readState(path) {
  const raw = await readFile(path, "utf8").catch(() => "");

  if (!raw) {
    return { offset: undefined };
  }

  const parsed = JSON.parse(raw);

  return {
    offset: Number.isInteger(parsed.offset) ? parsed.offset : undefined,
  };
}

async function writeState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
