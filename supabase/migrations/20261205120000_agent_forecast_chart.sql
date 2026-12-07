-- Agent ready's own forecast chart (recent candles + predicted path,
-- probability bands and Target / Invalidation / Magnet levels) — drawn
-- inline under the reply. Persisted like positions_list/navigate_to, since
-- the feed is reloaded straight from this table after every send and by
-- the realtime subscription; a transient-only field would vanish.
alter table public.agent_messages
  add column if not exists forecast_chart jsonb;
