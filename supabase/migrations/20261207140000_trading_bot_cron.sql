-- Internal trading bot: runs constantly — every minute — scanning every coin
-- for an entry or exit (the runner still honours strategy.intervalMinutes,
-- and does nothing while mode = 'off' or the kill switch is on). Uses the
-- shared cron secret from Vault (same as buy-signal-scan).
select cron.unschedule('bot-runner') where exists (select 1 from cron.job where jobname = 'bot-runner');
select cron.schedule(
  'bot-runner',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://odkutrsfiqlydqpudpli.supabase.co/functions/v1/bot-runner',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'btc_price_alert_cron_secret' limit 1)
    ),
    body := '{"action":"run"}'::jsonb,
    timeout_milliseconds := 280000
  );
  $$
);
