-- Live Twilio call monitoring registry.
--
-- These tables are accessed through server-side routes using the Supabase
-- service role. RLS is enabled with no anonymous policies so browser clients
-- cannot read caller metadata or transcripts directly.

create table if not exists public.active_call_sessions (
  id                text primary key,
  call_sid          text unique,
  conversation_id   text unique,
  agent_id          text not null,
  protected_number  text not null,
  caller_number     text,
  status            text not null,
  monitoring_status text not null,
  risk_level        text not null default 'LOW',
  risk_score        integer not null default 0,
  decision          text,
  started_at        timestamptz not null default now(),
  ended_at          timestamptz,
  last_event_at     timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.live_call_events (
  id                uuid primary key default gen_random_uuid(),
  session_id        text not null references public.active_call_sessions(id) on delete cascade,
  conversation_id   text,
  event_type        text not null,
  speaker           text,
  text              text,
  signals           jsonb not null default '[]'::jsonb,
  risk_delta        integer not null default 0,
  provider_event    jsonb,
  provider_event_at timestamptz,
  created_at        timestamptz not null default now()
);

create index if not exists active_call_sessions_status_started_at_idx
  on public.active_call_sessions (status, started_at desc);

create index if not exists active_call_sessions_conversation_id_idx
  on public.active_call_sessions (conversation_id);

create index if not exists active_call_sessions_call_sid_idx
  on public.active_call_sessions (call_sid);

create index if not exists live_call_events_session_id_created_at_idx
  on public.live_call_events (session_id, created_at);

alter table public.active_call_sessions enable row level security;
alter table public.live_call_events enable row level security;
