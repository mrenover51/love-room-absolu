-- Local preparation only. Empty budget: no reservation/status/data backfill.
begin;
create table public.calendar_fetch_budget (
 provider text not null check(provider in ('booking','airbnb')),
 utc_day date not null,
 attempts integer not null check(attempts between 1 and 2),
 last_url_sha256 text not null check(last_url_sha256 ~ '^[0-9a-f]{64}$'),
 updated_at timestamptz not null default now(),
 primary key(provider,utc_day)
);
alter table public.calendar_fetch_budget enable row level security;
revoke all on public.calendar_fetch_budget from public,anon,authenticated,service_role;
grant select on public.calendar_fetch_budget to service_role;
create function public.claim_calendar_fetch(p_provider text,p_url_sha256 text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_day date := (clock_timestamp() at time zone 'UTC')::date; v_attempt integer;
begin
 if p_provider is null or p_provider not in ('booking','airbnb')
  or p_url_sha256 is null or p_url_sha256 !~ '^[0-9a-f]{64}$' then
  raise exception 'ICAL_FETCH_CLAIM_INVALID';
 end if;
 insert into public.calendar_fetch_budget(provider,utc_day,attempts,last_url_sha256)
 values(p_provider,v_day,1,p_url_sha256)
 on conflict(provider,utc_day) do update
  set attempts=public.calendar_fetch_budget.attempts+1,
      last_url_sha256=excluded.last_url_sha256,updated_at=clock_timestamp()
  where public.calendar_fetch_budget.attempts<2
 returning attempts into v_attempt;
 return jsonb_build_object('allowed',v_attempt is not null,'attempt',v_attempt,
  'utcDay',v_day,'serverNow',clock_timestamp(),
  'expiresAt',(v_day+1)::timestamp at time zone 'UTC');
end $$;
revoke all on function public.claim_calendar_fetch(text,text) from public,anon,authenticated;
grant execute on function public.claim_calendar_fetch(text,text) to service_role;
commit;
