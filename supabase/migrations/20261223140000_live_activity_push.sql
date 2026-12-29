-- Dynamic Island live price: keep the Live Activity moving while the app
-- is closed. The app registers each activity's push token (plus the
-- device's FCM token, which FCM needs to route it) through
-- register_live_activity(); live-activity-push runs every minute and sends
-- the current price for each registered coin.

create table if not exists public.live_activity_tokens (
  token       text primary key,          -- ActivityKit push token (hex)
  fcm_token   text not null,             -- device FCM registration token
  symbol      text not null,             -- e.g. BTC
  user_id     uuid references auth.users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists live_activity_tokens_updated_idx on public.live_activity_tokens (updated_at);

alter table public.live_activity_tokens enable row level security;
-- No policies: only the service role (edge function) reads/writes rows;
-- clients go through register_live_activity() below.
grant all on public.live_activity_tokens to service_role;

create or replace function public.register_live_activity(p_token text, p_fcm_token text, p_symbol text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_token is null or length(p_token) < 16 or length(p_token) > 512
     or p_fcm_token is null or length(p_fcm_token) < 16 or length(p_fcm_token) > 4096
     or p_symbol !~ '^[A-Z0-9]{1,15}$' then
    raise exception 'invalid live activity registration';
  end if;
  -- One activity per device: a new token replaces that device's old one.
  delete from public.live_activity_tokens where fcm_token = p_fcm_token and token <> p_token;
  insert into public.live_activity_tokens (token, fcm_token, symbol, user_id, updated_at)
  values (p_token, p_fcm_token, p_symbol, auth.uid(), now())
  on conflict (token) do update
    set fcm_token = excluded.fcm_token, symbol = excluded.symbol,
        user_id = coalesce(excluded.user_id, public.live_activity_tokens.user_id), updated_at = now();
end;
$$;
revoke all on function public.register_live_activity(text, text, text) from public;
grant execute on function public.register_live_activity(text, text, text) to anon, authenticated;

-- Every minute (iOS budgets frequent Live Activity updates; once a minute is
-- well within it and matches the ticker cache).
select cron.unschedule('live-activity-push') where exists (select 1 from cron.job where jobname = 'live-activity-push');
select cron.schedule(
  'live-activity-push',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://odkutrsfiqlydqpudpli.supabase.co/functions/v1/live-activity-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'btc_price_alert_cron_secret' limit 1)
    ),
    body := '{}'::jsonb
  );
  $$
);
