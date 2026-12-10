-- Breaking-news reliability:
--  • news_seen: every headline link daily-brief-push has seen (replaces the
--    newest-pubDate watermark that dropped late-published stories).
--  • news_source_health: per-feed / per-function heartbeat + failures, read
--    by the watchdog that emails the admin when something breaks.
--  • daily_brief_alert_state.last_digest_at: the routine digest stays at
--    ≤ 1 per 10 min while the breaking check runs every 2 min.
-- All server-only (service_role); no client access.
create table if not exists public.news_seen (
  url          text primary key,
  title        text not null,
  source       text,
  category     text,
  published_at timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists news_seen_created_at_idx on public.news_seen (created_at);
alter table public.news_seen enable row level security;
revoke all on public.news_seen from anon, authenticated;
grant all on public.news_seen to service_role;

create table if not exists public.news_source_health (
  source               text primary key,
  last_ok_at           timestamptz,
  last_run_at          timestamptz,
  last_error           text,
  last_error_at        timestamptz,
  consecutive_failures int not null default 0,
  alerted_at           timestamptz
);
alter table public.news_source_health enable row level security;
revoke all on public.news_source_health from anon, authenticated;
grant all on public.news_source_health to service_role;

alter table public.daily_brief_alert_state add column if not exists last_digest_at timestamptz;

create index if not exists user_notifications_type_created_idx on public.user_notifications (type, created_at desc);

-- Breaking check every 2 minutes (was 10).
select cron.unschedule('daily-brief-push') where exists (select 1 from cron.job where jobname = 'daily-brief-push');
select cron.schedule(
  'daily-brief-push',
  '*/2 * * * *',
  $$
  select net.http_post(
    url := 'https://odkutrsfiqlydqpudpli.supabase.co/functions/v1/daily-brief-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'btc_price_alert_cron_secret' limit 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);
