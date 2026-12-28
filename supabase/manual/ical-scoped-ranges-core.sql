-- Generator input for 052. Never execute this fragment independently.
create table public.calendar_scoped_reviews (
 id uuid primary key, reservation_id uuid not null references public.reservations(id),
 starts_on date not null, ends_on date not null check(ends_on>starts_on and ends_on-starts_on<=90),
 expected_state_sha256 text not null, source_sha256 text not null,
 admin_id uuid not null references auth.users(id), evidence_ref text not null,
 note text not null, created_at timestamptz not null default now()
);
create table public.calendar_scoped_revocations (
 review_id uuid primary key references public.calendar_scoped_reviews(id),
 admin_id uuid not null references auth.users(id), note text not null,
 created_at timestamptz not null default now()
);
create index calendar_scoped_reviews_reservation on public.calendar_scoped_reviews(reservation_id);
alter table public.calendar_scoped_reviews enable row level security;
alter table public.calendar_scoped_revocations enable row level security;
revoke all on public.calendar_scoped_reviews,public.calendar_scoped_revocations from public,anon,authenticated,service_role;
grant select on public.calendar_scoped_reviews,public.calendar_scoped_revocations to service_role;

create function public.calendar_scope_state_hash(r public.reservations)
returns text language sql stable set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
 select encode(sha256(convert_to(to_jsonb(r)::text,'UTF8')),'hex')
$$;

create function public.calendar_effective_reservation_ranges(r public.reservations)
returns datemultirange language sql stable security definer set search_path='' as $$
 select datemultirange(daterange(r.check_in,r.check_out,'[)')) - coalesce((
  select range_agg(daterange(d.starts_on,d.ends_on,'[)'))
  from public.calendar_scoped_reviews d
  where d.reservation_id=r.id and r.provider='booking' and r.status='confirmed'
    and d.expected_state_sha256=public.calendar_scope_state_hash(r)
    and d.source_sha256=(select encode(sha256(convert_to(btrim(s.import_url),'UTF8')),'hex') from public.calendar_sources s where s.provider=r.provider and s.enabled)
    and not exists(select 1 from public.calendar_scoped_revocations x where x.review_id=d.id)
    and r.approval_request_id is null
    and not exists(select 1 from public.reservation_requests q where q.reservation_id=r.id)
    and not exists(select 1 from public.reservation_options o where o.reservation_id=r.id)
    and not exists(select 1 from public.reservation_communications c where c.reservation_id=r.id)
    and not exists(select 1 from public.email_logs e where e.reservation_id=r.id)
    and not exists(select 1 from public.calendar_blocks b where b.provider=r.provider and b.ical_uid=r.ical_uid
      and b.status in('confirmed','blocked') and b.object_kind<>'technical_block')
 ),'{}'::datemultirange)
$$;

create view public.calendar_effective_reservations as
 select r.*,lower(x.span) as effective_check_in,upper(x.span) as effective_check_out
 from public.reservations r cross join lateral unnest(public.calendar_effective_reservation_ranges(r)) x(span);
revoke all on public.calendar_effective_reservations from public,anon,authenticated,service_role;
grant select on public.calendar_effective_reservations to service_role;

create function public.review_calendar_scope(p_decision_id uuid,p_reservation_id uuid,p_admin_id uuid,
 p_start date,p_end date,p_expected_state_sha256 text,p_note text,p_evidence_ref text,p_preserve jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare r public.reservations%rowtype; v_source text; g jsonb; s date; e date; previous public.calendar_scoped_reviews%rowtype;
begin
 perform pg_advisory_xact_lock(hashtext('ical:booking'));
 perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if p_decision_id is null or not exists(select 1 from public.admin_profiles where user_id=p_admin_id and role='owner')
  or length(btrim(coalesce(p_note,'')))<40 or length(btrim(coalesce(p_evidence_ref,'')))<8 then raise exception 'SCOPED_REVIEW_EVIDENCE_REQUIRED'; end if;
 select * into strict r from public.reservations where id=p_reservation_id for update;
 if r.provider<>'booking' or r.source::text<>'booking' or r.ical_uid is null or r.status<>'confirmed'
  or r.ical_identity_kind<>'legacy_unknown' or r.approval_request_id is not null or public.calendar_scope_state_hash(r) is distinct from p_expected_state_sha256
  or p_start is null or p_end is null or p_start<r.check_in or p_end>r.check_out or p_end<=p_start or p_end-p_start>90
  or r.subtotal<>0 or r.extras_total<>0 or r.taxes<>0 or r.total<>0
  or r.stripe_checkout_session is not null or r.stripe_payment_intent is not null
  or r.stripe_checkout_session_id is not null or r.stripe_payment_intent_id is not null
  or exists(select 1 from public.reservation_requests where reservation_id=r.id)
  or exists(select 1 from public.reservation_options where reservation_id=r.id)
  or exists(select 1 from public.reservation_communications where reservation_id=r.id)
  or exists(select 1 from public.email_logs where reservation_id=r.id)
  or not exists(select 1 from public.calendar_blocks b where b.provider=r.provider and b.ical_uid=r.ical_uid and b.object_kind='technical_block' and b.status in('confirmed','blocked'))
  or exists(select 1 from public.calendar_blocks b where b.provider=r.provider and b.ical_uid=r.ical_uid and b.object_kind<>'technical_block' and b.status in('confirmed','blocked'))
 then raise exception 'SCOPED_REVIEW_PRECONDITION_FAILED'; end if;
 select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex') into v_source
 from public.calendar_sources where provider=r.provider and enabled and nullif(btrim(import_url),'') is not null;
 if v_source is null then raise exception 'SCOPED_REVIEW_SOURCE_REQUIRED'; end if;
 if jsonb_typeof(p_preserve) is distinct from 'array' or jsonb_array_length(p_preserve)=0 then raise exception 'SCOPED_REVIEW_PROTECTIONS_REQUIRED'; end if;
 for g in select value from jsonb_array_elements(p_preserve) loop
  s:=(g->>'start')::date;e:=(g->>'end')::date;
  if s is null or e is null or e<=s or s<p_start or e>p_end
   or not (exists(select 1 from public.blocked_dates b where b.source='manual' and b.start_date<=s and b.end_date>=e)
    or exists(select 1 from public.calendar_blocks b where b.status in('confirmed','blocked') and b.start_date<=s and b.end_date>=e and not(b.provider=r.provider and b.ical_uid=r.ical_uid))
    or exists(select 1 from public.reservations other where other.id<>r.id and other.status='confirmed' and other.check_in<=s and other.check_out>=e))
  then raise exception 'SCOPED_REVIEW_PROTECTION_MISSING'; end if;
 end loop;
 select * into previous from public.calendar_scoped_reviews where id=p_decision_id;
 if found then
  if previous.reservation_id is distinct from r.id or previous.starts_on is distinct from p_start or previous.ends_on is distinct from p_end
   or previous.expected_state_sha256 is distinct from p_expected_state_sha256 or previous.source_sha256 is distinct from v_source
   or previous.admin_id is distinct from p_admin_id or previous.evidence_ref is distinct from p_evidence_ref
   or exists(select 1 from public.calendar_scoped_revocations where review_id=p_decision_id)
  then raise exception 'SCOPED_REVIEW_IDEMPOTENCY_CONFLICT'; end if;
  return p_decision_id;
 end if;
 insert into public.calendar_scoped_reviews(id,reservation_id,starts_on,ends_on,expected_state_sha256,source_sha256,admin_id,evidence_ref,note)
 values(p_decision_id,r.id,p_start,p_end,p_expected_state_sha256,v_source,p_admin_id,left(p_evidence_ref,300),left(p_note,1000));
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values(r.provider,r.id,'scope_non_customer_review',jsonb_build_object('stateSha256',p_expected_state_sha256,'status',r.status,'start',r.check_in,'end',r.check_out),
 jsonb_build_object('decisionId',p_decision_id,'start',p_start,'end',p_end,'evidenceRef',left(p_evidence_ref,300),'protected',p_preserve),p_admin_id);
 return p_decision_id;
end $$;

create function public.revoke_calendar_scope(p_decision_id uuid,p_admin_id uuid,p_note text)
returns void language plpgsql security definer set search_path='' as $$
declare d public.calendar_scoped_reviews%rowtype;
begin
 perform pg_advisory_xact_lock(hashtext('ical:booking'));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if not exists(select 1 from public.admin_profiles where user_id=p_admin_id and role='owner') or length(btrim(coalesce(p_note,'')))<40 then raise exception 'SCOPED_REVIEW_EVIDENCE_REQUIRED'; end if;
 select * into strict d from public.calendar_scoped_reviews where id=p_decision_id;
 insert into public.calendar_scoped_revocations(review_id,admin_id,note) values(d.id,p_admin_id,left(p_note,1000)) on conflict do nothing;
 if found then insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values('booking',d.reservation_id,'revoke_scope_review',jsonb_build_object('decisionId',d.id),jsonb_build_object('note',left(p_note,1000)),p_admin_id);end if;
end $$;
revoke all on function public.calendar_scope_state_hash(public.reservations),public.calendar_effective_reservation_ranges(public.reservations),
 public.review_calendar_scope(uuid,uuid,uuid,date,date,text,text,text,jsonb),public.revoke_calendar_scope(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.calendar_scope_state_hash(public.reservations),public.calendar_effective_reservation_ranges(public.reservations),
 public.review_calendar_scope(uuid,uuid,uuid,date,date,text,text,text,jsonb),public.revoke_calendar_scope(uuid,uuid,text) to service_role;
