-- Personalised Markets row: which cards a signed-in user chose, in order
-- (e.g. {status,trending,etf,funding}). Users update their own row through
-- the existing profiles policies; billing columns stay protected by the
-- profiles_guard_billing trigger.
alter table public.profiles add column if not exists market_cards text[];
