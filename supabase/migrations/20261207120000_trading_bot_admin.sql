-- Internal trading bot (team only): admin list, config, decision log, orders.
-- Spot only to start (BTC, ETH, NEAR, ZEC). Everything is admin-only via RLS;
-- the bot runner itself uses the service role.

create table if not exists public.bot_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

create table if not exists public.bot_config (
  id int primary key default 1 check (id = 1),           -- single row
  mode text not null default 'off' check (mode in ('off', 'dry_run', 'live')),
  kill_switch boolean not null default false,
  -- [{ "symbol": "BTC", "enabled": true, "allocationUsd": 500, "maxPositionUsd": 1000 }]
  coins jsonb not null default '[
    {"symbol":"BTC","enabled":true,"allocationUsd":250,"maxPositionUsd":1000},
    {"symbol":"ETH","enabled":true,"allocationUsd":250,"maxPositionUsd":1000},
    {"symbol":"NEAR","enabled":true,"allocationUsd":100,"maxPositionUsd":400},
    {"symbol":"ZEC","enabled":true,"allocationUsd":100,"maxPositionUsd":400}
  ]'::jsonb,
  max_daily_loss_usd numeric not null default 200,
  max_orders_per_day int not null default 20,
  -- strategy knobs (rule-based, spot long-only)
  strategy jsonb not null default '{
    "horizon":"24h",
    "minConfidence":70,
    "minProvisionAgree":5,
    "takeProfit":"target",
    "stopLoss":"invalidation",
    "intervalMinutes":15
  }'::jsonb,
  last_run_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id)
);
insert into public.bot_config (id) values (1) on conflict (id) do nothing;

create table if not exists public.bot_decisions (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  mode text not null,                                      -- dry_run | live
  symbol text not null,
  action text not null,                                    -- buy | sell | hold | skip
  size_usd numeric,
  price numeric,
  reason text,
  signals jsonb
);
create index if not exists bot_decisions_at_idx on public.bot_decisions (at desc);

create table if not exists public.bot_orders (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  mode text not null,                                      -- dry_run | live
  symbol text not null,
  side text not null check (side in ('buy', 'sell')),
  size_usd numeric,
  qty numeric,
  price numeric,
  status text not null default 'pending',                  -- pending | filled | cancelled | failed | simulated
  client_order_id text unique,
  exchange_order_id text,
  fee_usd numeric,
  decision_id bigint references public.bot_decisions (id),
  error text
);
create index if not exists bot_orders_at_idx on public.bot_orders (at desc);

-- Admin check used by every policy.
create or replace function public.is_bot_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.bot_admins where user_id = auth.uid());
$$;

alter table public.bot_admins enable row level security;
alter table public.bot_config enable row level security;
alter table public.bot_decisions enable row level security;
alter table public.bot_orders enable row level security;

-- Admins can see who's an admin (and a user can see their own row).
drop policy if exists bot_admins_read on public.bot_admins;
create policy bot_admins_read on public.bot_admins for select using (user_id = auth.uid() or public.is_bot_admin());

drop policy if exists bot_config_read on public.bot_config;
create policy bot_config_read on public.bot_config for select using (public.is_bot_admin());
drop policy if exists bot_config_write on public.bot_config;
create policy bot_config_write on public.bot_config for update using (public.is_bot_admin()) with check (public.is_bot_admin());

drop policy if exists bot_decisions_read on public.bot_decisions;
create policy bot_decisions_read on public.bot_decisions for select using (public.is_bot_admin());
drop policy if exists bot_orders_read on public.bot_orders;
create policy bot_orders_read on public.bot_orders for select using (public.is_bot_admin());

-- Explicit Data API grants (Supabase no longer auto-grants new tables).
grant select on public.bot_admins to authenticated;
grant select, update on public.bot_config to authenticated;
grant select on public.bot_decisions to authenticated;
grant select on public.bot_orders to authenticated;
grant all on public.bot_admins, public.bot_config, public.bot_decisions, public.bot_orders to service_role;
grant execute on function public.is_bot_admin() to authenticated;
