-- Rollback: restore previous application first, drop new RPC/indexes/columns.
-- Does not change the GitHub Actions schedule or the Europe/Paris eligibility rules.
begin;
alter table public.reservation_communications add column if not exists next_attempt_at timestamptz;
alter table public.notifications add column if not exists dedupe_key text;
create unique index if not exists notifications_dedupe_key_key on public.notifications(dedupe_key);
alter table public.seo_audits add column if not exists report_hash text;
create unique index if not exists seo_audits_report_hash_key on public.seo_audits(report_hash);
create index if not exists communications_pending_confirmation on public.reservation_communications(reservation_id)
  where type='confirmation' and sent_at is null and status in ('pending','failed');
create index if not exists reservations_confirmed_arrival on public.reservations(check_in,id) where status='confirmed';
create index if not exists reservations_confirmed_departure on public.reservations(check_out,id) where status='confirmed';

create or replace function public.guest_communication_candidates(p_now timestamptz,p_after uuid default null,p_limit integer default 100)
returns table(id uuid) language sql stable security definer set search_path='' as $$
  select r.id from public.reservations r where r.status='confirmed'
    and (p_after is null or r.id>p_after)
    and r.guest_email not like '%@invalid.local'
    and (r.check_in between (p_now at time zone 'Europe/Paris')::date and (p_now at time zone 'Europe/Paris')::date+8
      or r.check_out between (p_now at time zone 'Europe/Paris')::date-1 and (p_now at time zone 'Europe/Paris')::date
      or exists(select 1 from public.reservation_communications c where c.reservation_id=r.id
        and c.type='confirmation' and c.sent_at is null and c.status in ('pending','failed')
        and (c.next_attempt_at is null or c.next_attempt_at<=p_now)))
  order by r.id limit greatest(1,least(p_limit,100));
$$;
revoke all on function public.guest_communication_candidates(timestamptz,uuid,integer) from public,anon,authenticated;
grant execute on function public.guest_communication_candidates(timestamptz,uuid,integer) to service_role;
commit;
