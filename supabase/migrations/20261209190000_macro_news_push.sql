-- Official-source macro alerts (Fed FOMC statements/minutes). One row per
-- feed item seen by macro-news-push, claimed before pushing so overlapping
-- runs never push twice. Server-only: no client access.
create table if not exists public.macro_news_seen (
  guid         text primary key,
  source       text not null,
  title        text not null,
  kind         text,
  published_at timestamptz,
  pushed_at    timestamptz,
  push_title   text,
  push_body    text,
  sent         int,
  created_at   timestamptz not null default now()
);
alter table public.macro_news_seen enable row level security;
revoke all on public.macro_news_seen from anon, authenticated;
grant all on public.macro_news_seen to service_role;

-- Every minute: the FOMC statement hits the Fed's feed at release time.
select cron.unschedule('macro-news-push') where exists (select 1 from cron.job where jobname = 'macro-news-push');
select cron.schedule(
  'macro-news-push',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://odkutrsfiqlydqpudpli.supabase.co/functions/v1/macro-news-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'btc_price_alert_cron_secret' limit 1)
    ),
    body := '{}'::jsonb
  );
  $$
);
