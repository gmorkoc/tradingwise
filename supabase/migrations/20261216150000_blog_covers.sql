-- Blog covers: an AI-generated illustration per article (magazine-write
-- edge function, "covers" mode), stored in a public bucket. Articles without
-- one fall back to the drawn cover in lib/magazine.ts.
alter table public.magazine_posts add column if not exists cover_url text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('blog-covers', 'blog-covers', true, 5242880, array['image/webp', 'image/png', 'image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "blog covers are publicly readable" on storage.objects;
create policy "blog covers are publicly readable"
  on storage.objects for select
  using (bucket_id = 'blog-covers');
-- Uploads come only from the edge function (service role bypasses RLS).

-- Paid AI covers were switched off the same day (free only): no schedule.
-- cover_url stays for any image added by hand later; the drawn cover is used
-- when it's empty.
select cron.unschedule('blog-covers') where exists (select 1 from cron.job where jobname = 'blog-covers');
