-- Telegram caregiver registration storage for Interceptor.
-- Replaces the previous local JSON file store (which is not durable on
-- serverless filesystems such as Vercel) with Supabase Postgres tables.
--
-- These tables are written to exclusively by server-side code using the
-- Supabase service role key. Row Level Security is enabled with no policies
-- so that the anon / publishable keys (and therefore browser clients) have
-- no access; the service role bypasses RLS.

create table if not exists public.telegram_registrations (
  chat_id          text primary key,
  protected_number text not null,
  chat_type        text not null,
  username         text,
  first_name       text,
  updated_at       timestamptz not null default now()
);

create table if not exists public.telegram_pending_setups (
  chat_id      text primary key,
  requested_at timestamptz not null default now()
);

alter table public.telegram_registrations enable row level security;
alter table public.telegram_pending_setups enable row level security;
