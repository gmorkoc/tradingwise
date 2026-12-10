-- Round $1,000 BTC level crossing alerts: the $1k bucket BTC was last
-- confirmed in (null = initialize on the next run, no push).
alter table public.btc_price_alert_state add column if not exists last_k_level int;
