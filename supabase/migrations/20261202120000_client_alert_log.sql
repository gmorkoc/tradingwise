-- Hidden log of alerts the app raises ON THE DEVICE (in-app price alert
-- toasts etc.) — those never pass through a server push, so without this
-- there's no record to trace a wrong one afterwards.
--
-- Write-only for users: signed-in users may INSERT their own rows; there is
-- no SELECT / UPDATE / DELETE policy, so no user can read the log (it never
-- shows anywhere in the app). Only the service role (support / debugging)
-- reads it.
create table if not exists public.client_alert_log (
  id bigserial primary key,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  kind text not null,                 -- e.g. 'price_alert'
  coin text,
  direction text,                     -- 'above' | 'below'
  target_price numeric,
  price numeric,                      -- price that triggered it
  prev_price numeric,                 -- the poll just before
  charted_coin text,                  -- coin on screen at the time
  platform text,                      -- 'ios' | 'android' | 'web'
  details jsonb
);

create index if not exists client_alert_log_user_time on public.client_alert_log (user_id, created_at desc);

alter table public.client_alert_log enable row level security;

drop policy if exists "client_alert_log insert own" on public.client_alert_log;
create policy "client_alert_log insert own"
  on public.client_alert_log for insert to authenticated
  with check (user_id = auth.uid());

-- Supabase no longer auto-grants Data API access to new tables: insert only.
-- Also strip any default grants, so reading stays impossible even if a
-- policy is added by mistake later.
revoke all on table public.client_alert_log from anon, authenticated;
grant insert on table public.client_alert_log to authenticated;
grant usage, select on sequence public.client_alert_log_id_seq to authenticated;
