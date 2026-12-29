-- LOCAL PACKAGE INPUT. Generated install is additive and INACTIVE by default.
create table public.calendar_simple_control(
 id boolean primary key default true check(id), active boolean not null default false,
 batch_id uuid, manifest_sha256 text, activated_at timestamptz, horizon_start date, horizon_end date,
 receipt jsonb, source_before jsonb
);
insert into public.calendar_simple_control(id) values(true);
create table public.calendar_technical_archive(
 kind text not null check(kind in('block','reservation','conflict')), object_id uuid not null,
 batch_id uuid not null, before_state jsonb not null, archived_at timestamptz not null default now(),
 primary key(kind,object_id)
);
create table public.calendar_simple_state(
 provider text primary key check(provider in('booking','airbnb')),
 source_sha256 text not null, technical_ranges datemultirange not null default '{}',
 reservation_events jsonb not null default '[]', previous_technical_ranges datemultirange not null default '{}',
 previous_observed_at timestamptz, last_observed_at timestamptz,
 candidate jsonb, candidate_reason text, baseline_at timestamptz not null default now()
);
create table public.calendar_simple_holds(
 id uuid primary key default gen_random_uuid(), provider text not null,
 start_date date not null,end_date date not null check(end_date>start_date),evidence_ref text not null
);
alter table public.calendar_simple_control enable row level security;
alter table public.calendar_technical_archive enable row level security;
alter table public.calendar_simple_state enable row level security;
alter table public.calendar_simple_holds enable row level security;
revoke all on public.calendar_simple_control,public.calendar_technical_archive,public.calendar_simple_state,public.calendar_simple_holds from public,anon,authenticated,service_role;
grant select on public.calendar_simple_control,public.calendar_technical_archive,public.calendar_simple_state,public.calendar_simple_holds to service_role;

create function public.calendar_simple_enabled() returns boolean language sql stable security definer set search_path='' as $$
 select active from public.calendar_simple_control where id
$$;
create function public.calendar_object_archived(p_kind text,p_id uuid) returns boolean language sql stable security definer set search_path='' as $$
 select public.calendar_simple_enabled() and exists(select 1 from public.calendar_technical_archive where kind=p_kind and object_id=p_id)
$$;

-- Preserve the calendar_blocks row shape for existing SQL/application readers.
create view public.calendar_active_blocks as
 select b.* from public.calendar_blocks b where not public.calendar_object_archived('block',b.id)
 union all
 select x.* from (
   select s.provider,'technical:'||lower(u.span)::text||':'||upper(u.span)::text uid,
     lower(u.span) starts_on,upper(u.span) ends_on,'technical_block'::text kind,s.last_observed_at observed
   from public.calendar_simple_state s cross join lateral unnest(s.technical_ranges)u(span)
   union all select s.provider,e->>'uid',(e->>'start')::date,(e->>'end')::date,'reservation',s.last_observed_at
   from public.calendar_simple_state s cross join lateral jsonb_array_elements(s.reservation_events)e
   union all select provider,'hold:'||id::text,start_date,end_date,'technical_block',null from public.calendar_simple_holds
 ) q cross join lateral jsonb_populate_record(null::public.calendar_blocks,jsonb_build_object(
   'id',md5(q.provider||':'||q.uid||':'||q.starts_on::text||':'||q.ends_on::text)::uuid,
   'provider',q.provider,'external_id',q.uid,'ical_uid',q.uid,'start_date',q.starts_on,'end_date',q.ends_on,
   'summary','Occupation externe','status','confirmed','object_kind',q.kind,'reconciliation_state','current',
   'last_sync',q.observed,'created_at',coalesce(q.observed,now()))) x
 where public.calendar_simple_enabled() and not exists(
  select 1 from public.calendar_blocks b where not public.calendar_object_archived('block',b.id)
   and b.provider=q.provider and b.ical_uid=q.uid and b.start_date=q.starts_on and b.end_date=q.ends_on and b.status in('confirmed','blocked')
 );
create view public.calendar_current_conflicts as
 select c.* from public.calendar_conflicts c where not public.calendar_object_archived('conflict',c.id);
create view public.calendar_current_reservations as
 select r.* from public.reservations r where not public.calendar_object_archived('reservation',r.id);
revoke all on public.calendar_active_blocks,public.calendar_current_conflicts,public.calendar_current_reservations from public,anon,authenticated,service_role;
grant select on public.calendar_active_blocks,public.calendar_current_conflicts,public.calendar_current_reservations to service_role;

create function public.calendar_archive_frozen() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if public.calendar_object_archived(case when tg_table_name='reservations' then 'reservation' else 'block' end,old.id)
 then raise exception 'ICAL_ARCHIVED_OBJECT_READ_ONLY';end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger calendar_archive_reservation_guard before update or delete on public.reservations for each row execute function public.calendar_archive_frozen();
create trigger calendar_archive_block_guard before update or delete on public.calendar_blocks for each row execute function public.calendar_archive_frozen();

create function public.calendar_simple_result(p_events integer,p_previous integer,p_protected integer,p_reason text) returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('imported',0,'updated',0,'cancelled',0,'conflicts',0,
 'previousActive',p_previous,'missing',p_protected,'missingPercentage',0,
 'protected',p_protected,'suspicious',p_protected>0,'decision',p_reason)
$$;

create function public.sync_simple_calendar(p_provider text,p_events jsonb,p_synced_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare s public.calendar_simple_state%rowtype;e jsonb;v_source text;v_uid text;v_start date;v_end date;
 v_day date:=(p_synced_at at time zone 'UTC')::date;v_newtech datemultirange;v_removed datemultirange;
 v_remove datemultirange:='{}';v_tech datemultirange;v_real jsonb:='[]';v_old jsonb;v_guard text;
 v_protected integer:=0;v_reason text:='snapshot_accepted';v_missing_nights integer:=0;v_independent boolean;
 v_seen text[]:='{}';v_prior integer;v_snapshot text;v_input jsonb:='[]';v_owner_conflicts integer:=0;v_overlap integer;
begin
 perform pg_advisory_xact_lock(hashtext('ical:'||p_provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if not public.calendar_simple_enabled() then raise exception 'ICAL_SIMPLE_MODE_INACTIVE';end if;
 if p_provider not in('booking','airbnb') or p_provider is null or p_synced_at is null or p_synced_at>clock_timestamp()+interval '5 minutes'
   or jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events)>500 then raise exception 'ICAL_EVENT_INVALID';end if;
 select * into strict s from public.calendar_simple_state where provider=p_provider for update;
 if p_synced_at<=s.last_observed_at then raise exception 'ICAL_STALE_SNAPSHOT';end if;
 select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex')into v_source from public.calendar_sources where provider=p_provider and enabled;
 if v_source is distinct from s.source_sha256 then raise exception 'ICAL_SOURCE_CHANGED';end if;
 for e in select value from jsonb_array_elements(p_events) loop
  v_uid:=nullif(btrim(e->>'uid'),'');v_start:=(e->>'start')::date;v_end:=(e->>'end')::date;
  if v_uid is null or v_uid=any(v_seen) or v_start is null or v_end is null or v_end<=v_start
    or e->>'kind' not in('block','reservation') or e->>'kind' is null
    or jsonb_typeof(e->'cancelled') is distinct from 'boolean'
    or e->>'sourceFingerprint' is distinct from v_source then raise exception 'ICAL_EVENT_INVALID_OR_SOURCE_CHANGED';end if;
  v_seen:=array_append(v_seen,v_uid);
 end loop;
 v_prior:=jsonb_array_length(s.reservation_events)+(select count(*)from unnest(s.technical_ranges));
 -- A complete syntactic calendar is not proof that an empty feed is commercially complete.
 if jsonb_array_length(p_events)=0 then
  update public.calendar_simple_state set candidate=p_events,candidate_reason='empty_snapshot_review',last_observed_at=p_synced_at where provider=p_provider;
  update public.calendar_sources set last_sync=p_synced_at,status='error',last_error='ICAL_EMPTY_SNAPSHOT_PROTECTED',
   suspicious_snapshot=true,reconciliation_blocked=true,protected_count=greatest(v_prior,1),updated_at=p_synced_at where provider=p_provider;
  return public.calendar_simple_result(0,v_prior,greatest(v_prior,1),'empty_snapshot_review');
 end if;
 for e in select value from jsonb_array_elements(p_events) loop
  v_guard:=public.guard_calendar_owner_decision(p_provider,e,v_source,p_synced_at);
  if v_guard='applied' then continue;end if;
  if v_guard='conflict' then v_owner_conflicts:=v_owner_conflicts+1;end if;
  v_input:=v_input||jsonb_build_array(e);
 end loop;
 -- Technical data are a multirange, not one row per transient provider UID.
 select coalesce(range_agg(daterange(greatest((x->>'start')::date,v_day),(x->>'end')::date,'[)')),'{}'::datemultirange)
 into v_newtech from jsonb_array_elements(v_input)x where x->>'kind'='block' and not(x->>'cancelled')::boolean and (x->>'end')::date>v_day;
 s.technical_ranges:=s.technical_ranges * datemultirange(daterange(v_day,null,'[)'));
 v_removed:=s.technical_ranges-v_newtech;
 select coalesce(sum(upper(x)-lower(x)),0) into v_missing_nights from unnest(v_removed)x;
 v_independent:=s.previous_observed_at is not null and s.previous_observed_at::date<v_day and p_synced_at>=s.previous_observed_at+interval '20 hours';
 if v_missing_nights<=7 and v_independent then v_remove:=v_removed-s.previous_technical_ranges;end if;
 v_tech:=(s.technical_ranges+v_newtech)-v_remove;
 if v_tech-v_newtech<>'{}'::datemultirange then
  v_protected:=(select count(*)from unnest(v_tech-v_newtech));
  v_reason:=case when v_missing_nights>7 then 'technical_variation_review' else 'independent_snapshot_pending' end;
 end if;
 -- A real/ambiguous external event is never converted into a paid reservation.
 for e in select value from jsonb_array_elements(v_input) where value->>'kind'='reservation' loop
  if not(e->>'cancelled')::boolean and (e->>'end')::date>v_day then
   v_real:=v_real||jsonb_build_array(jsonb_build_object('uid',e->>'uid','start',e->>'start','end',e->>'end'));
  end if;
 end loop;
 v_protected:=v_protected+v_owner_conflicts;
 if v_owner_conflicts>0 then v_reason:='owner_decision_conflict';end if;
 for v_old in select value from jsonb_array_elements(s.reservation_events) loop
  if (v_old->>'end')::date<=v_day then continue;end if;
  if exists(select 1 from jsonb_array_elements(v_real)n where n=v_old) then continue;end if;
  if exists(select 1 from jsonb_array_elements(p_events)n where n->>'uid'=v_old->>'uid' and n->>'start'=v_old->>'start'
    and n->>'end'=v_old->>'end' and (n->>'cancelled')::boolean) then continue;end if;
  v_real:=v_real||jsonb_build_array(v_old);v_protected:=v_protected+1;v_reason:='external_reservation_review';
 end loop;
 select count(*) into v_overlap from jsonb_array_elements(v_real)n where
  exists(select 1 from public.calendar_effective_reservations r where r.effective_check_in<(n->>'end')::date and r.effective_check_out>(n->>'start')::date
   and (r.status='confirmed' or r.status='pending_payment' and r.payment_expires_at>now())
   and not(r.provider=p_provider and r.ical_uid=n->>'uid' and r.effective_check_in=(n->>'start')::date and r.effective_check_out=(n->>'end')::date))
  or exists(select 1 from public.calendar_simple_state o cross join lateral jsonb_array_elements(o.reservation_events)r
   where o.provider<>p_provider and (r->>'start')::date<(n->>'end')::date and (r->>'end')::date>(n->>'start')::date);
 if v_overlap>0 then v_protected:=v_protected+v_overlap;v_reason:='reservation_overlap_review';end if;
 if v_owner_conflicts>0 then v_reason:='owner_decision_conflict';end if;
 -- Refuse pathological unbounded changes; preserve last good state on transaction failure.
 if jsonb_array_length(v_real)>500 or (select count(*)from unnest(v_tech))>500 then raise exception 'ICAL_ACTIVE_SET_LIMIT';end if;
 v_snapshot:=encode(sha256(convert_to(p_events::text,'UTF8')),'hex');
 insert into public.calendar_snapshot_observations(provider,observed_at,last_seen_at,observation_day,source_fingerprint,payload_fingerprint,events)
 values(p_provider,p_synced_at,p_synced_at,v_day,v_source,v_snapshot,p_events)
 on conflict(provider,observation_day,source_fingerprint,payload_fingerprint) do update set last_seen_at=excluded.last_seen_at;
 update public.calendar_simple_state set technical_ranges=v_tech,reservation_events=v_real,
  previous_technical_ranges=v_newtech,previous_observed_at=p_synced_at,last_observed_at=p_synced_at,
  candidate=case when v_protected>0 then p_events else null end,candidate_reason=case when v_protected>0 then v_reason else null end
 where provider=p_provider;
 update public.calendar_sources set last_sync=p_synced_at,status='ok',imported_count=jsonb_array_length(p_events),
  last_successful_sync=case when v_protected=0 then p_synced_at else last_successful_sync end,
  last_error=case when v_protected>0 then 'ICAL_CURRENT_SNAPSHOT_REVIEW' else null end,
  suspicious_snapshot=v_protected>0,reconciliation_blocked=v_protected>0,protected_count=v_protected,
  missing_count=v_protected,previous_active_count=v_prior,missing_percentage=0,updated_at=p_synced_at where provider=p_provider;
 return public.calendar_simple_result(jsonb_array_length(p_events),v_prior,v_protected,v_reason);
end $$;

revoke all on function public.calendar_simple_enabled(),public.calendar_object_archived(text,uuid),public.calendar_archive_frozen(),
 public.calendar_simple_result(integer,integer,integer,text),public.sync_simple_calendar(text,jsonb,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.calendar_simple_enabled(),public.calendar_object_archived(text,uuid) to service_role;
