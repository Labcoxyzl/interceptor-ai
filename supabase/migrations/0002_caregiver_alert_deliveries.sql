-- Tracks caregiver alerts sent for provider conversations so fallback
-- polling cannot send duplicate Telegram notifications.

create table if not exists public.caregiver_alert_deliveries (
  conversation_id  text primary key,
  chat_id          text not null,
  protected_number text not null,
  delivered_at     timestamptz not null default now()
);

alter table public.caregiver_alert_deliveries enable row level security;
