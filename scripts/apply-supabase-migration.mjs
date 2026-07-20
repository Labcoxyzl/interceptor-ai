import { readFile } from "node:fs/promises";
import { Client } from "pg";

// Applies a Supabase SQL migration to the project's Postgres database via the
// IPv4 session pooler, auto-detecting the region.
// Reads SUPABASE_PROJECT_ID and SUPABASE_PASSWORD from .env.local. Never prints
// the password.

async function readEnvLocal() {
  const raw = await readFile(".env.local", "utf8");
  const env = {};
  for (const line of raw.split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) env[match[1]] = match[2].trim();
  }
  return env;
}

const REGIONS = [
  "ap-southeast-1",
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "ap-southeast-2",
  "eu-central-1",
  "eu-west-1",
  "ap-northeast-1",
  "ap-south-1",
  "ap-northeast-2",
  "ca-central-1",
  "sa-east-1",
  "eu-west-2",
  "eu-west-3",
];

async function main() {
  const env = await readEnvLocal();
  const ref = env.SUPABASE_PROJECT_ID;
  const password = env.SUPABASE_PASSWORD;
  if (!ref || !password) {
    throw new Error("SUPABASE_PROJECT_ID or SUPABASE_PASSWORD missing in .env.local");
  }

  const migrationPath =
    process.argv[2] ?? "supabase/migrations/0001_telegram_registrations.sql";
  const sql = await readFile(migrationPath, "utf8");

  const hosts = [];
  for (const prefix of ["aws-1", "aws-0"]) {
    for (const region of REGIONS) {
      hosts.push(`${prefix}-${region}.pooler.supabase.com`);
    }
  }

  for (const host of hosts) {
    const region = host;
    const client = new Client({
      host,
      port: 5432,
      user: `postgres.${ref}`,
      password,
      database: "postgres",
      ssl: { rejectUnauthorized: false },
      connectionTimeoutMillis: 8000,
      statement_timeout: 20000,
    });

    try {
      await client.connect();
      await client.query(sql);
      const { rows } = await client.query(
        `select table_name from information_schema.tables
         where table_schema = 'public'
           and table_name in (
             'telegram_registrations',
             'telegram_pending_setups',
             'caregiver_alert_deliveries'
           )
         order by table_name;`,
      );
      await client.end();
      console.log(
        `OK migration=${migrationPath} region=${region} tables=${rows.map((r) => r.table_name).join(",")}`,
      );
      return;
    } catch (error) {
      await client.end().catch(() => {});
      const msg = String(error?.message ?? error);
      // Wrong region / tenant routing or auth-against-wrong-tenant -> try next.
      if (
        msg.includes("Tenant or user not found") ||
        msg.includes("ENOTFOUND") ||
        msg.includes("ETIMEDOUT") ||
        msg.includes("timeout") ||
        msg.includes("ECONNREFUSED") ||
        msg.includes("SASL")
      ) {
        console.error(`skip region=${region}: ${msg}`);
        continue;
      }
      throw error;
    }
  }

  throw new Error("Could not connect to the Supabase pooler in any known region.");
}

main().catch((error) => {
  console.error("FAILED:", error.message);
  process.exit(1);
});
