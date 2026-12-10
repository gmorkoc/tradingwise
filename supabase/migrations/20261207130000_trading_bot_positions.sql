-- Internal trading bot: open spot positions (one per coin per mode) and
-- realized P&L on sells. Admin-read via RLS; the runner uses the service role.
create table if not exists public.bot_positions (
  mode text not null check (mode in ('dry_run', 'live')),
  symbol text not null,
  qty numeric not null,
  avg_price numeric not null,
  cost_usd numeric not null,
  take_profit numeric,
  stop_loss numeric,
  opened_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (mode, symbol)
);

alter table public.bot_orders add column if not exists pnl_usd numeric;
alter table public.bot_orders add column if not exists reason text;

alter table public.bot_positions enable row level security;
drop policy if exists bot_positions_read on public.bot_positions;
create policy bot_positions_read on public.bot_positions for select using (public.is_bot_admin());

grant select on public.bot_positions to authenticated;
grant all on public.bot_positions to service_role;
