-- Brand name is always lowercase "coinhintz". The referral reward
-- notification (migration 20261026120000) said "CoinHintz" — same
-- function, only that title changed. Also fixes notifications already sent.

create or replace function public.reward_referral_on_signup()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  inv record;
  rewarded_count int;
begin
  if new.email is null then
    return new;
  end if;

  select * into inv
  from public.referral_invites
  where lower(invitee_email) = lower(new.email)
    and rewarded_at is null
    and inviter_id <> new.id
  order by created_at asc
  limit 1;

  if inv is null then
    return new;
  end if;

  select count(*) into rewarded_count
  from public.referral_invites
  where inviter_id = inv.inviter_id and rewarded_at is not null;

  if rewarded_count >= 20 then
    update public.referral_invites
      set invitee_id = new.id
      where id = inv.id;
    return new;
  end if;

  -- +$10,000 paper cash (creates the portfolio at the normal $100,000
  -- start + the reward if the inviter hasn't opened paper trading yet).
  insert into public.paper_portfolios (user_id, cash_balance)
  values (inv.inviter_id, 110000)
  on conflict (user_id) do update
    set cash_balance = public.paper_portfolios.cash_balance + 10000,
        updated_at = now();

  update public.referral_invites
    set invitee_id = new.id, rewarded_at = now()
    where id = inv.id;

  -- Any other inviters of this same email don't get paid again.
  update public.referral_invites
    set invitee_id = new.id
    where lower(invitee_email) = lower(new.email)
      and rewarded_at is null
      and id <> inv.id;

  insert into public.user_notifications (user_id, type, title, body, data)
  values (
    inv.inviter_id,
    'referral_reward',
    'Your friend joined coinhintz 🎉',
    'You just got $10,000 in free paper trading cash for inviting them.',
    jsonb_build_object('type', 'referral_reward')
  );

  return new;
exception when others then
  -- Never block a signup because of the reward.
  return new;
end;
$$;

-- Notifications already sent with the old spelling.
update public.user_notifications
  set title = replace(title, 'CoinHintz', 'coinhintz')
  where title like '%CoinHintz%';
