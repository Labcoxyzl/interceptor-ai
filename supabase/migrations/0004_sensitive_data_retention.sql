-- Support the daily authenticated retention purge configured in vercel.json.
-- The application defaults to 30 days and deletes events before sessions so
-- this works both with and without relying on the session cascade.

create index if not exists live_call_events_created_at_idx
  on public.live_call_events (created_at);

create index if not exists active_call_sessions_updated_at_idx
  on public.active_call_sessions (updated_at);

create index if not exists caregiver_alert_deliveries_delivered_at_idx
  on public.caregiver_alert_deliveries (delivered_at);
