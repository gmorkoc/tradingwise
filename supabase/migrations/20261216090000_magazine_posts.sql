-- coinhintz Magazine: original AI-written Bitcoin/crypto articles, one per
-- day (magazine-write edge function, pg_cron below). Read publicly by the
-- website's /magazine pages (Vercel middleware) and the app; written only
-- by the service role inside the edge function.
create table if not exists public.magazine_posts (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  description text not null,
  -- [{ "h": "Section heading", "p": ["paragraph", ...] }, ...]
  body jsonb not null,
  -- Stories the article is based on: [{ "title", "url", "source" }, ...]
  sources jsonb not null default '[]'::jsonb,
  tags text[] not null default '{}',
  coins text[] not null default '{}',
  -- Key numbers shown in the article's fact box, e.g. [{ "k": "BTC", "v": "$104,212" }]
  facts jsonb not null default '[]'::jsonb,
  published_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists magazine_posts_published_idx on public.magazine_posts (published_at desc);

alter table public.magazine_posts enable row level security;

drop policy if exists "magazine posts are public" on public.magazine_posts;
create policy "magazine posts are public" on public.magazine_posts
  for select to anon, authenticated using (true);

grant select on public.magazine_posts to anon, authenticated;
grant all on public.magazine_posts to service_role;

-- One new article every day at 13:00 UTC (US morning, Europe afternoon).
select cron.schedule(
  'magazine-write',
  '0 13 * * *',
  $$
  select net.http_post(
    url := 'https://odkutrsfiqlydqpudpli.supabase.co/functions/v1/magazine-write',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'btc_price_alert_cron_secret' limit 1)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 150000
  );
  $$
);
