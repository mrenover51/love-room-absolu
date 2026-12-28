-- Additive owner-decision enforcement. No business data backfill.
begin;
do $guard$ begin
 if not exists(select 1 from pg_proc where oid='public.sync_external_calendar(text,jsonb,timestamptz)'::regprocedure and prosecdef and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='76e15e2e28b43ecedab32631522a6ed76a92b5d76166f2f90fdb71c455697587') then raise exception 'OWNER_DECISION_SYNC_SOURCE_CHANGED';end if;
end $guard$;
-- Durable owner decisions are authoritative for an exact provider/UID/source/date identity.
-- No provider-wide exclusions, inferred customer cancellations, or data backfill.
create index calendar_owner_reviews_uid_idx on public.calendar_reconciliation_actions(provider,ical_uid)
 where action='owner_airbnb_pair_review';
create index calendar_owner_review_revocations_idx on public.calendar_reconciliation_actions((evidence->>'reviewId'))
 where action in('reverse_owner_airbnb_review','revoke_owner_ical_review');
create function public.calendar_active_owner_reviews(p_provider text,p_uid text)
returns setof public.calendar_reconciliation_actions language sql stable security definer set search_path='' as $$
 select a.* from public.calendar_reconciliation_actions a
 where a.provider=p_provider and a.ical_uid=p_uid and a.action='owner_airbnb_pair_review'
 and not exists(select 1 from public.calendar_reconciliation_actions revoked
  where revoked.action in('reverse_owner_airbnb_review','revoke_owner_ical_review')
   and revoked.evidence->>'reviewId'=a.id::text)
$$;

create function public.guard_calendar_owner_decision(p_provider text,p_event jsonb,p_source text,p_observed timestamptz)
returns text language plpgsql security definer set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare a public.calendar_reconciliation_actions%rowtype;r public.reservations%rowtype;b public.calendar_blocks%rowtype;
 n integer;s date:=(p_event->>'start')::date;e date:=(p_event->>'end')::date;reason text;hold uuid;
begin
 select count(*) into n from public.calendar_active_owner_reviews(p_provider,btrim(p_event->>'uid'));
 if n=0 then return 'none';end if;
 select * into a from public.calendar_active_owner_reviews(p_provider,btrim(p_event->>'uid')) order by created_at desc,id limit 1;
 select * into r from public.reservations where id=a.object_id;
 select * into b from public.calendar_blocks where id=(a.before_state->'block'->>'id')::uuid;
 reason:=case
  when n<>1 then 'ambiguous_owner_decisions'
  when a.admin_id is null or coalesce(a.evidence->>'kind','') not in('voluntary_closure','proven_inactive')
   or length(btrim(coalesce(a.evidence->>'proof','')))<8
   or (a.before_state->'reservation'->>'id')::uuid is distinct from a.object_id then 'invalid_owner_evidence'
  when a.evidence->>'sourceSha256' is distinct from p_source then 'owner_decision_source_changed'
  when s is distinct from (a.before_state->>'start')::date or e is distinct from (a.before_state->>'end')::date then 'owner_decision_dates_changed'
  when r.id is null or b.id is null or r.provider<>p_provider or r.source::text<>p_provider or b.provider<>p_provider
   or r.ical_uid is distinct from a.ical_uid or b.ical_uid is distinct from a.ical_uid
   or r.check_in<>s or r.check_out<>e or b.start_date<>s or b.end_date<>e then 'owner_decision_identity_changed'
  when r.subtotal<>0 or r.extras_total<>0 or r.taxes<>0 or r.total<>0 or r.approval_request_id is not null
   or r.stripe_checkout_session is not null or r.stripe_payment_intent is not null
   or r.stripe_checkout_session_id is not null or r.stripe_payment_intent_id is not null
   or exists(select 1 from public.reservation_requests where reservation_id=r.id)
   or exists(select 1 from public.reservation_options where reservation_id=r.id)
   or exists(select 1 from public.reservation_communications where reservation_id=r.id)
   or exists(select 1 from public.email_logs where reservation_id=r.id) then 'owner_decision_business_changed'
  when a.evidence->>'kind'='voluntary_closure' and not exists(select 1 from public.blocked_dates
   where source='manual' and start_date<=s and end_date>=e) then 'owner_decision_closure_missing'
  when r.status<>'cancelled' or r.sync_status<>'cancelled' or b.status<>'cancelled'
   or b.reconciliation_state<>'cancelled_explicit' then 'owner_decision_state_changed'
  else null end;
 if reason is not null then
  -- Keep the original pair unchanged, and conservatively protect contradictory dates.
  insert into public.blocked_dates(start_date,end_date,source,external_uid,reason)
   values(s,e,p_provider::public.reservation_source,
    'owner-conflict:'||encode(sha256(convert_to(a.id::text||':'||coalesce(p_source,'')||':'||s::text||':'||e::text||':'||reason,'UTF8')),'hex'),
    'Conflit avec une decision proprietaire iCal - verification requise')
   on conflict(source,external_uid)do nothing returning id into hold;
  if not exists(select 1 from public.calendar_reconciliation_actions x where x.action='owner_ical_decision_conflict'
    and x.evidence->>'reviewId'=a.id::text and x.evidence->>'reason'=reason
    and x.evidence->>'start'=s::text and x.evidence->>'end'=e::text and x.evidence->>'sourceSha256' is not distinct from p_source) then
   insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)
    values(p_provider,a.ical_uid,a.object_id,'owner_ical_decision_conflict','{}',jsonb_build_object(
     'reviewId',a.id,'reason',reason,'start',s,'end',e,'sourceSha256',p_source,'observedAt',p_observed,'protectiveHoldId',hold));
  end if;
  return 'conflict';
 end if;
 if not exists(select 1 from public.calendar_reconciliation_actions x where x.action='owner_ical_decision_applied'
  and x.evidence->>'reviewId'=a.id::text) then
  insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)
   values(p_provider,a.ical_uid,a.object_id,'owner_ical_decision_applied','{}',jsonb_build_object(
    'reviewId',a.id,'kind',a.evidence->>'kind','start',s,'end',e,'sourceSha256',p_source,'observedAt',p_observed));
 end if;
 return 'applied';
end $$;

create function public.revoke_calendar_owner_decision(p_review uuid,p_admin uuid,p_note text)
returns uuid language plpgsql security definer set search_path='' as $$
declare a public.calendar_reconciliation_actions%rowtype;v_id uuid;
begin
 if not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
  or length(btrim(coalesce(p_note,'')))<40 then raise exception 'OWNER_DECISION_AUTHORIZATION_REQUIRED';end if;
 select * into strict a from public.calendar_reconciliation_actions where id=p_review and action='owner_airbnb_pair_review';
 perform pg_advisory_xact_lock(hashtext('ical:'||a.provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 select id into v_id from public.calendar_reconciliation_actions where action in('reverse_owner_airbnb_review','revoke_owner_ical_review')
  and evidence->>'reviewId'=a.id::text order by created_at limit 1;
 if v_id is not null then return v_id;end if;
 insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence,admin_id)
  values(a.provider,a.ical_uid,a.object_id,'revoke_owner_ical_review','{}',jsonb_build_object('reviewId',a.id,'note',p_note),p_admin)
  returning id into v_id;
 return v_id;
end $$;

create function public.reapply_calendar_owner_decision(p_review uuid,p_admin uuid,p_reservation_sha256 text,p_block_sha256 text,p_note text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare a public.calendar_reconciliation_actions%rowtype;r public.reservations%rowtype;b public.calendar_blocks%rowtype;
 v_source text;v_before jsonb;v_action uuid;
begin
 if not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
  or length(btrim(coalesce(p_note,'')))<40 then raise exception 'OWNER_DECISION_AUTHORIZATION_REQUIRED';end if;
 select * into strict a from public.calendar_reconciliation_actions where id=p_review and action='owner_airbnb_pair_review';
 perform pg_advisory_xact_lock(hashtext('ical:'||a.provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if (select count(*)from public.calendar_active_owner_reviews(a.provider,a.ical_uid))<>1
  or not exists(select 1 from public.calendar_active_owner_reviews(a.provider,a.ical_uid)where id=a.id)
  or a.admin_id is null or length(btrim(coalesce(a.evidence->>'proof','')))<8
  or coalesce(a.evidence->>'kind','') not in('voluntary_closure','proven_inactive') then raise exception 'OWNER_DECISION_NOT_ACTIVE';end if;
 select * into strict r from public.reservations where id=a.object_id for update;
 select * into strict b from public.calendar_blocks where id=(a.before_state->'block'->>'id')::uuid for update;
 select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex')into v_source from public.calendar_sources where provider=a.provider and enabled;
 if public.calendar_scope_state_hash(r) is distinct from p_reservation_sha256
  or encode(sha256(convert_to(to_jsonb(b)::text,'UTF8')),'hex')is distinct from p_block_sha256
  or a.evidence->>'sourceSha256' is distinct from v_source or r.provider<>a.provider or r.source::text<>a.provider
  or b.provider<>a.provider or r.ical_uid is distinct from a.ical_uid or b.ical_uid is distinct from a.ical_uid
  or r.check_in is distinct from(a.before_state->>'start')::date or r.check_out is distinct from(a.before_state->>'end')::date
  or b.start_date<>r.check_in or b.end_date<>r.check_out or r.subtotal<>0 or r.extras_total<>0 or r.taxes<>0 or r.total<>0
  or r.approval_request_id is not null or r.stripe_checkout_session is not null or r.stripe_payment_intent is not null
  or r.stripe_checkout_session_id is not null or r.stripe_payment_intent_id is not null
  or exists(select 1 from public.reservation_requests where reservation_id=r.id)
  or exists(select 1 from public.reservation_options where reservation_id=r.id)
  or exists(select 1 from public.reservation_communications where reservation_id=r.id)
  or exists(select 1 from public.email_logs where reservation_id=r.id)
  or exists(select 1 from public.blocked_dates where source='direct' and external_uid=r.id::text)
  or a.evidence->>'kind'='voluntary_closure' and not exists(select 1 from public.blocked_dates
   where source='manual' and start_date<=r.check_in and end_date>=r.check_out)
 then raise exception 'OWNER_DECISION_REAPPLY_STATE_CHANGED_OR_BUSINESS_LINKED';end if;
 if r.status='cancelled' and r.sync_status='cancelled' and b.status='cancelled' and b.reconciliation_state='cancelled_explicit'
 then return jsonb_build_object('reviewId',a.id,'alreadyApplied',true);end if;
 v_before:=jsonb_build_object('reservationSha256',p_reservation_sha256,'blockSha256',p_block_sha256,
  'reservationStatus',r.status,'syncStatus',r.sync_status,'blockStatus',b.status,'reconciliationState',b.reconciliation_state);
 update public.reservations set status='cancelled',sync_status='cancelled',updated_at=clock_timestamp()where id=r.id;
 update public.calendar_blocks set status='cancelled',reconciliation_state='cancelled_explicit'where id=b.id;
 insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence,admin_id)
  values(a.provider,a.ical_uid,a.object_id,'reapply_owner_ical_review',v_before,jsonb_build_object('reviewId',a.id,'note',p_note),p_admin)
  returning id into v_action;
 return jsonb_build_object('reviewId',a.id,'actionId',v_action,'reservationId',r.id,'blockId',b.id,'reapplied',true);
end $$;

revoke all on function public.calendar_active_owner_reviews(text,text),public.guard_calendar_owner_decision(text,jsonb,text,timestamptz),
 public.revoke_calendar_owner_decision(uuid,uuid,text),public.reapply_calendar_owner_decision(uuid,uuid,text,text,text)from public,anon,authenticated,service_role;
grant execute on function public.revoke_calendar_owner_decision(uuid,uuid,text),public.reapply_calendar_owner_decision(uuid,uuid,text,text,text)to service_role;

create or replace function public.sync_external_calendar(
  p_provider text,
  p_events jsonb,
  p_synced_at timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_event jsonb;
  v_owner_decision text;
  v_owner_conflicts integer := 0;
  v_day date := (p_synced_at at time zone 'UTC')::date;
  v_coverage datemultirange;
  v_url_fingerprint text;
  v_observation_fingerprint text;
  v_payload_fingerprint text;
  v_baseline boolean := false;
  v_active_events integer;
  v_customer_missing integer := 0;
  v_row record;
  v_was_error boolean := false;
  v_superseded integer := 0;
  v_uid text;
  v_start date;
  v_end date;
  v_summary text;
  v_kind text;
  v_seen_uids text[] := array[]::text[];
  v_reservation_id uuid;
  v_primary_id uuid;
  v_primary_provider text;
  v_primary_uid text;
  v_primary_start date;
  v_primary_end date;
  v_current_key text;
  v_primary_key text;
  v_object_a text;
  v_object_b text;
  v_existed boolean;
  v_changed boolean;
  v_imported integer := 0;
  v_updated integer := 0;
  v_cancelled integer := 0;
  v_conflicts integer := 0;
  v_previous_active integer := 0;
  v_missing integer := 0;
  v_protected integer := 0;
  v_missing_percentage numeric(6,2) := 0;
  v_suspicious boolean := false;
  v_decision text := 'no_changes';
begin
  if p_provider is null or p_provider not in ('booking', 'airbnb') then
    raise exception 'ICAL_PROVIDER_INVALID' using errcode = 'P0001';
  end if;
  if p_events is null or jsonb_typeof(p_events) <> 'array' then
    raise exception 'ICAL_EVENTS_INVALID' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtext('ical:' || p_provider));
  -- Serialize persisted external changes with checkout, moves and confirmation.
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));

  if p_synced_at is null or p_synced_at > now() + interval '5 minutes' then
    raise exception 'ICAL_OBSERVATION_TIME_INVALID';
  end if;
  if exists(select 1 from public.calendar_sources where provider=p_provider and last_sync>p_synced_at) then
    raise exception 'ICAL_STALE_SNAPSHOT';
  end if;
  select encode(sha256(convert_to(btrim(coalesce(import_url,'')),'UTF8')),'hex'),
    reconciliation_baseline_fingerprint = encode(sha256(convert_to(btrim(coalesce(import_url,'')),'UTF8')),'hex')
      and reconciliation_baseline_at is not null and nullif(btrim(import_url),'') is not null,
    encode(sha256(convert_to(btrim(coalesce(import_url,'')) || ':' || coalesce(extract(epoch from reconciliation_baseline_at)::text,''),'UTF8')),'hex'),
    status='error'
  into v_url_fingerprint,v_baseline,v_observation_fingerprint,v_was_error
  from public.calendar_sources where provider=p_provider;
  v_baseline := coalesce(v_baseline,false);
  -- Validate the complete payload before any write.
  for v_event in select value from jsonb_array_elements(p_events)
  loop
    if jsonb_typeof(v_event) <> 'object' then
      raise exception 'ICAL_EVENT_INVALID' using errcode = 'P0001';
    end if;
    -- Optional for deployed three-argument callers; supplied by the new app.
    -- Bind downloaded evidence to the stored configuration under the same lock.
    if v_event ? 'sourceFingerprint' and exists(select 1 from public.calendar_sources
      where provider=p_provider and nullif(btrim(import_url),'') is not null)
      and v_event->>'sourceFingerprint' is distinct from v_url_fingerprint then
      raise exception 'ICAL_SOURCE_CHANGED' using errcode='P0001';
    end if;
    v_uid := nullif(btrim(v_event->>'uid'), '');
    if v_uid is null
      or nullif(btrim(v_event->>'reference'), '') is null
      or nullif(btrim(v_event->>'email'), '') is null then
      raise exception 'ICAL_EVENT_REQUIRED_FIELD_MISSING' using errcode = 'P0001';
    end if;
    begin
      v_start := (v_event->>'start')::date;
      v_end := (v_event->>'end')::date;
    exception when others then
      raise exception 'ICAL_EVENT_DATE_INVALID' using errcode = 'P0001';
    end;
    if v_start is null or v_end is null or v_end <= v_start then
      raise exception 'ICAL_EVENT_INVALID' using errcode = 'P0001';
    end if;
    if v_event ? 'cancelled' and jsonb_typeof(v_event->'cancelled') <> 'boolean' then
      raise exception 'ICAL_EVENT_CANCELLED_INVALID' using errcode = 'P0001';
    end if;
    if v_event ? 'kind' and v_event->>'kind' not in ('block','reservation') then
      raise exception 'ICAL_EVENT_KIND_INVALID' using errcode = 'P0001';
    end if;
    if v_uid = any(v_seen_uids) then
      raise exception 'ICAL_EVENT_UID_DUPLICATE' using errcode = 'P0001';
    end if;
    if exists(select 1 from public.reservations r where r.provider=p_provider and r.ical_uid=v_uid
      and r.source::text<>p_provider) and not exists(select 1 from public.calendar_active_owner_reviews(p_provider,v_uid)) then
      raise exception 'ICAL_IDENTITY_COLLISION_PROTECTED' using errcode='P0001';
    end if;
    v_seen_uids := array_append(v_seen_uids, v_uid);
  end loop;

  select count(*) into v_previous_active
  from (
    select ical_uid from public.reservations
    where provider = p_provider and ical_uid is not null and status <> 'cancelled' and check_out > v_day
    union
    select ical_uid from public.calendar_blocks
    where provider = p_provider and ical_uid is not null and status in ('confirmed','blocked') and end_date > v_day
  ) active_uids;

  if jsonb_array_length(p_events) = 0 then
    update public.calendar_sources
    set status = 'error', last_sync = p_synced_at, imported_count = 0,
        suspicious_snapshot = true, reconciliation_blocked = true,
        protected_count = v_previous_active, previous_active_count = v_previous_active,
        missing_count = v_previous_active,
        missing_percentage = case when v_previous_active > 0 then 100 else 0 end,
        last_error = 'ICAL_EMPTY_SNAPSHOT_PROTECTED', updated_at = p_synced_at
    where provider = p_provider;
    return jsonb_build_object(
      'imported', 0, 'updated', 0, 'cancelled', 0, 'conflicts', 0,
      'previousActive', v_previous_active, 'missing', v_previous_active,
      'missingPercentage', case when v_previous_active > 0 then 100 else 0 end,
      'protected', v_previous_active, 'suspicious', true,
      'decision', 'empty_snapshot_protected'
    );
  end if;

  select count(*) into v_missing
  from (
    select ical_uid from public.reservations
    where provider = p_provider and ical_uid is not null and status <> 'cancelled' and check_out > v_day
    union
    select ical_uid from public.calendar_blocks
    where provider = p_provider and ical_uid is not null and status in ('confirmed','blocked') and end_date > v_day
  ) active_uids
  where not exists (
    select 1 from jsonb_array_elements(p_events) event
    where event->>'uid' = active_uids.ical_uid
  );

  if v_previous_active > 0 then
    v_missing_percentage := round((v_missing::numeric * 100) / v_previous_active, 2);
  end if;
  v_suspicious := v_missing > 1
    or (v_missing > 0 and v_missing * 2 >= v_previous_active);

  for v_event in select value from jsonb_array_elements(p_events)
  loop
    v_uid := btrim(v_event->>'uid');
    v_start := (v_event->>'start')::date;
    v_end := (v_event->>'end')::date;
    v_summary := coalesce(nullif(btrim(v_event->>'summary'), ''), 'Indisponible');
    -- SQL remains authoritative even if an older application omitted kind.
    v_kind := case
      when lower(v_summary) ~ '(^|[^[:alnum:]])(closed[[:space:]-]*[-:]?[[:space:]]*)?not[[:space:]]+available([^[:alnum:]]|$)'
        then 'block'
      else coalesce(v_event->>'kind', 'reservation')
    end;

    -- Owner decisions must run before either block or reservation UPSERT.
    v_owner_decision:=public.guard_calendar_owner_decision(p_provider,v_event,v_url_fingerprint,p_synced_at);
    if v_owner_decision<>'none' then
      if v_owner_decision='conflict' then v_owner_conflicts:=v_owner_conflicts+1;v_conflicts:=v_conflicts+1;end if;
      continue;
    end if;

    insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)
      select p_provider,v_uid,b.id,'provider_block_update',
        jsonb_build_object('start',b.start_date,'end',b.end_date,'status',b.status,'kind',b.object_kind,'reconciliation_state',b.reconciliation_state),
        jsonb_build_object('start',v_start,'end',v_end,'kind',v_kind,'cancelled',v_event->'cancelled')
      from public.calendar_blocks b where b.provider=p_provider and b.ical_uid=v_uid
        and (b.start_date,b.end_date,b.status,b.object_kind) is distinct from
          (v_start,v_end,case when coalesce((v_event->>'cancelled')::boolean,false) then 'cancelled' else 'confirmed' end,
           case when v_kind='block' then 'technical_block' else 'reservation' end);
    insert into public.calendar_blocks(
      provider, external_id, ical_uid, start_date, end_date, summary,
      status, last_sync, object_kind, reconciliation_state
    ) values (
      p_provider, v_uid, v_uid, v_start, v_end, v_summary,
      case when coalesce((v_event->>'cancelled')::boolean, false) then 'cancelled' else 'confirmed' end,
      p_synced_at,
      case when v_kind = 'block' then 'technical_block' else 'reservation' end,
      case when coalesce((v_event->>'cancelled')::boolean,false) then 'cancelled_explicit' else 'current' end
    )
    on conflict (provider, ical_uid) do update set
      external_id = excluded.external_id, start_date = excluded.start_date,
      end_date = excluded.end_date, summary = excluded.summary,
      status = excluded.status, last_sync = excluded.last_sync,
      object_kind = excluded.object_kind, reconciliation_state=excluded.reconciliation_state;

    update public.calendar_missing_observations
      set consecutive_count=0,suspicious=false,resolved_at=p_synced_at,resolution='reappeared'
      where provider=p_provider and ical_uid=v_uid and resolved_at is null;

    if coalesce((v_event->>'cancelled')::boolean,false) then
      for v_row in select id,status,sync_status from public.reservations where provider=p_provider
        and ical_uid=v_uid and status<>'cancelled'
      loop
        insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)
          values(p_provider,v_uid,v_row.id,'explicit_provider_cancellation',
            jsonb_build_object('status',v_row.status,'sync_status',v_row.sync_status),jsonb_build_object('providerStatus','CANCELLED'));
        update public.reservations set status='cancelled',sync_status='cancelled',last_sync=p_synced_at,updated_at=p_synced_at where id=v_row.id;
        v_cancelled:=v_cancelled+1;
      end loop;
    end if;
    -- A technical closure blocks availability through calendar_blocks only.
    -- Any reservation created by an older migration is deliberately untouched.
    if v_kind = 'reservation' then
      select exists(
        select 1 from public.reservations
        where provider = p_provider and ical_uid = v_uid
      ) into v_existed;

      insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)
        select p_provider,v_uid,r.id,'provider_reservation_update',
          jsonb_build_object('start',r.check_in,'end',r.check_out,'status',r.status,'kind',r.ical_identity_kind),
          jsonb_build_object('start',v_start,'end',v_end,'cancelled',v_event->'cancelled')
        from public.reservations r where r.provider=p_provider and r.ical_uid=v_uid
          and (r.check_in,r.check_out,r.status::text) is distinct from
            (v_start,v_end,case when coalesce((v_event->>'cancelled')::boolean,false) then 'cancelled' else 'confirmed' end);
      insert into public.reservations(
        reference, check_in, check_out, nights, guest_first_name,
        guest_last_name, guest_email, guest_phone, guest_count,
        subtotal, extras_total, taxes, total, currency, payment_status,
        status, source, provider, external_id, ical_uid, last_sync, sync_status, ical_identity_kind
      ) values (
        btrim(v_event->>'reference'), v_start, v_end, v_end - v_start,
        case when p_provider = 'booking' then 'Voyageur Booking' else 'Voyageur Airbnb' end,
        '(iCal)', btrim(v_event->>'email'), 'Non transmis', 2,
        0, 0, 0, 0, 'eur', 'paid',
        case when coalesce((v_event->>'cancelled')::boolean, false)
          then 'cancelled'::public.reservation_status else 'confirmed'::public.reservation_status end,
        p_provider::public.reservation_source, p_provider, v_uid, v_uid,
        p_synced_at, 'synced', 'reservation'
      )
      on conflict (provider, ical_uid) where ical_uid is not null do update set
        check_in = excluded.check_in, check_out = excluded.check_out,
        nights = excluded.nights, status = excluded.status,
        external_id = excluded.external_id, last_sync = excluded.last_sync,
        sync_status = excluded.sync_status, ical_identity_kind='reservation', updated_at = p_synced_at
      where (public.reservations.check_in,public.reservations.check_out,public.reservations.nights,public.reservations.status,public.reservations.external_id,public.reservations.sync_status,public.reservations.ical_identity_kind)
        is distinct from (excluded.check_in,excluded.check_out,excluded.nights,excluded.status,excluded.external_id,excluded.sync_status,excluded.ical_identity_kind)
      returning id into v_reservation_id;
      v_changed := found;
      if not v_changed then select id into v_reservation_id from public.reservations where provider=p_provider and ical_uid=v_uid; end if;

      if v_existed then if v_changed then v_updated := v_updated + 1; end if;
      else v_imported := v_imported + 1;
      end if;

      if not coalesce((v_event->>'cancelled')::boolean, false) then
        select r.id, r.provider, r.ical_uid, r.check_in, r.check_out
        into v_primary_id, v_primary_provider, v_primary_uid, v_primary_start, v_primary_end
        from public.reservations r
        where r.id <> v_reservation_id
          and r.provider <> p_provider
          and r.status in ('confirmed','pending_payment')
          and r.check_in < v_end and r.check_out > v_start
          and (
            r.provider in ('site','manual')
            or exists (
              select 1 from public.calendar_blocks evidence
              where evidence.provider = r.provider
                and evidence.ical_uid = r.ical_uid
                and (evidence.object_kind = 'reservation' or r.ical_identity_kind='reservation')
            )
          )
        order by r.created_at
        limit 1;

        if v_primary_id is not null then
          v_current_key := 'reservation:' || p_provider || ':' || v_uid;
          v_primary_key := case
            when v_primary_provider in ('site','manual') or v_primary_uid is null
              then 'reservation:' || v_primary_provider || ':' || v_primary_id::text
            else 'reservation:' || v_primary_provider || ':' || v_primary_uid
          end;
          v_object_a := least(v_current_key, v_primary_key);
          v_object_b := greatest(v_current_key, v_primary_key);

          insert into public.calendar_conflicts(
            primary_reservation_id, conflicting_reservation_id, provider,
            start_date, end_date, status, object_a_key, object_b_key, conflict_kind
          ) values (
            v_primary_id, v_reservation_id, p_provider,
            greatest(v_primary_start, v_start), least(v_primary_end, v_end),
            'open', v_object_a, v_object_b, 'reservation_conflict'
          )
          on conflict (object_a_key, object_b_key)
            where object_a_key is not null and object_b_key is not null
          do update set
            primary_reservation_id = excluded.primary_reservation_id,
            conflicting_reservation_id = excluded.conflicting_reservation_id,
            start_date = excluded.start_date,
            end_date = excluded.end_date
          where public.calendar_conflicts.status = 'open';

          if found then
            v_conflicts := v_conflicts + 1;
            update public.reservations set sync_status = 'conflict'
            where id = v_reservation_id;
          end if;
        end if;
      end if;
    end if;
  end loop;


  select count(*) into v_active_events from jsonb_array_elements(p_events) e
    where not coalesce((e->>'cancelled')::boolean,false) and (e->>'end')::date>v_day;
  select coalesce(range_agg(daterange(greatest((e->>'start')::date,v_day),(e->>'end')::date,'[)')),'{}'::datemultirange)
    into v_coverage from jsonb_array_elements(p_events) e
    where not coalesce((e->>'cancelled')::boolean,false) and (e->>'end')::date>v_day;
  select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
    'uid',e->>'uid','start',e->>'start','end',e->>'end','kind',e->>'kind','cancelled',e->'cancelled') order by e->>'uid')::text,'[]'),'UTF8')),'hex')
    into v_payload_fingerprint from jsonb_array_elements(p_events) e;
  insert into public.calendar_snapshot_observations(provider,observed_at,last_seen_at,observation_day,source_fingerprint,payload_fingerprint,events)
    select p_provider,p_synced_at,p_synced_at,v_day,v_url_fingerprint,v_payload_fingerprint,
      coalesce(jsonb_agg(jsonb_build_object('uid',e->>'uid','start',e->>'start','end',e->>'end','kind',e->>'kind','cancelled',e->'cancelled') order by e->>'uid'),'[]'::jsonb)
    from jsonb_array_elements(p_events) e
    on conflict(provider,observation_day,source_fingerprint,payload_fingerprint) do update
      set last_seen_at=greatest(public.calendar_snapshot_observations.last_seen_at,excluded.last_seen_at);

  -- A missing observation is evidence, never authority to cancel a customer.
  -- Both a different UTC date AND 20 elapsed hours are required. URL / approved
  -- baseline changes, a download error, or reappearance start a new sequence.
  if v_active_events > 0 then
    insert into public.calendar_missing_observations(
      provider,ical_uid,consecutive_count,suspicious,first_missing_at,last_missing_at,
      observation_day,source_fingerprint,resolved_at,resolution)
    select p_provider,u.ical_uid,1,true,p_synced_at,p_synced_at,v_day,v_observation_fingerprint,null,null
    from (
      select ical_uid from public.reservations where provider=p_provider and ical_uid is not null
        and status<>'cancelled' and check_out>v_day
      union select ical_uid from public.calendar_blocks where provider=p_provider and ical_uid is not null
        and status in('confirmed','blocked') and end_date>v_day
    ) u where not(u.ical_uid=any(v_seen_uids))
    on conflict(provider,ical_uid) do update set
      consecutive_count=case
        when public.calendar_missing_observations.resolved_at is not null or v_was_error
          or public.calendar_missing_observations.source_fingerprint is distinct from excluded.source_fingerprint then 1
        when excluded.observation_day>public.calendar_missing_observations.observation_day
          and excluded.last_missing_at>=public.calendar_missing_observations.last_missing_at+interval '20 hours'
          then public.calendar_missing_observations.consecutive_count+1
        else public.calendar_missing_observations.consecutive_count end,
      last_missing_at=case
        when public.calendar_missing_observations.resolved_at is not null or v_was_error
          or public.calendar_missing_observations.source_fingerprint is distinct from excluded.source_fingerprint
          or (excluded.observation_day>public.calendar_missing_observations.observation_day
          and excluded.last_missing_at>=public.calendar_missing_observations.last_missing_at+interval '20 hours')
          then excluded.last_missing_at else public.calendar_missing_observations.last_missing_at end,
      observation_day=case
        when public.calendar_missing_observations.resolved_at is not null or v_was_error
          or public.calendar_missing_observations.source_fingerprint is distinct from excluded.source_fingerprint
          or (excluded.observation_day>public.calendar_missing_observations.observation_day
          and excluded.last_missing_at>=public.calendar_missing_observations.last_missing_at+interval '20 hours')
          then excluded.observation_day else public.calendar_missing_observations.observation_day end,
      source_fingerprint=excluded.source_fingerprint,suspicious=true,resolved_at=null,resolution=null;
  end if;

  update public.calendar_missing_observations o set resolved_at=p_synced_at,
    resolution='expired_history',suspicious=false
    where o.provider=p_provider and o.resolved_at is null and not exists(
      select 1 from public.reservations r where r.provider=o.provider and r.ical_uid=o.ical_uid
        and r.status<>'cancelled' and r.check_out>v_day)
      and not exists(select 1 from public.calendar_blocks b where b.provider=o.provider
        and b.ical_uid=o.ical_uid and b.status in('confirmed','blocked') and b.end_date>v_day);

  select count(*) into v_customer_missing from public.reservations r
    where r.provider=p_provider and r.ical_uid is not null and r.status<>'cancelled'
      and not public.calendar_customer_absence_acknowledged(r.id,r.check_in,r.check_out)
      and r.check_out>v_day and (not(r.ical_uid=any(v_seen_uids))
        or (r.ical_identity_kind='legacy_unknown' and exists(
          select 1 from public.calendar_blocks b where b.provider=r.provider
            and b.ical_uid=r.ical_uid and b.object_kind='technical_block')));

  for v_row in select b.* from public.calendar_blocks b
    where b.provider=p_provider and b.status in('confirmed','blocked') and b.end_date>v_day
      and not(b.ical_uid=any(v_seen_uids))
  loop
    if v_row.object_kind='technical_block'
      and not exists(select 1 from public.reservations r where r.provider=p_provider
        and r.ical_uid=v_row.ical_uid and r.status<>'cancelled' and r.check_out>v_day)
      and (
        -- Replacing technical UIDs is safe immediately ONLY when every future
        -- night remains covered by the freshly validated snapshot.
        datemultirange(daterange(greatest(v_row.start_date,v_day),v_row.end_date,'[)')) <@ v_coverage
        or (v_baseline and v_customer_missing=0 and v_active_events>0
          and not exists(select 1 from public.calendar_conflicts where provider=p_provider
            and status='open' and conflict_kind='reservation_conflict') and exists(
          select 1 from public.calendar_missing_observations o where o.provider=p_provider
            and o.ical_uid=v_row.ical_uid and o.source_fingerprint=v_observation_fingerprint
            and o.consecutive_count>=3 and o.resolved_at is null))
      ) then
      insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)
        values(p_provider,v_row.ical_uid,v_row.id,'retire_technical_block',
          jsonb_build_object('status',v_row.status,'reconciliation_state',v_row.reconciliation_state,'last_sync',v_row.last_sync),
          jsonb_build_object('covered',datemultirange(daterange(greatest(v_row.start_date,v_day),v_row.end_date,'[)')) <@ v_coverage,
            'baselineApproved',v_baseline,'payloadFingerprint',v_payload_fingerprint));
      update public.calendar_blocks set status='cancelled',reconciliation_state='superseded',last_sync=p_synced_at
        where id=v_row.id;
      update public.calendar_missing_observations set suspicious=false,resolved_at=p_synced_at,resolution='technical_superseded'
        where provider=p_provider and ical_uid=v_row.ical_uid;
      v_superseded:=v_superseded+1;
    else
      update public.calendar_blocks set reconciliation_state='quarantined'
        where id=v_row.id and reconciliation_state<>'quarantined';
    end if;
  end loop;

  select count(*) into v_protected from (
    select ical_uid from public.reservations where provider=p_provider and ical_uid is not null
      and status<>'cancelled' and check_out>v_day
    union select ical_uid from public.calendar_blocks where provider=p_provider and ical_uid is not null
      and status in('confirmed','blocked') and end_date>v_day
  ) u where (not(u.ical_uid=any(v_seen_uids)) or exists(
    select 1 from public.reservations r join public.calendar_blocks b
      on b.provider=r.provider and b.ical_uid=r.ical_uid
    where r.provider=p_provider and r.ical_uid=u.ical_uid and r.status<>'cancelled'
      and r.check_out>v_day and r.ical_identity_kind='legacy_unknown' and b.object_kind='technical_block'))
    and not exists(select 1 from public.reservations r where r.provider=p_provider and r.ical_uid=u.ical_uid
      and r.status<>'cancelled' and public.calendar_customer_absence_acknowledged(r.id,r.check_in,r.check_out));
  update public.calendar_missing_observations o set suspicious=false,resolved_at=p_synced_at,resolution='owner_verified_customer_retained'
    where o.provider=p_provider and exists(select 1 from public.reservations r
      where r.provider=o.provider and r.ical_uid=o.ical_uid and r.status<>'cancelled'
        and public.calendar_customer_absence_acknowledged(r.id,r.check_in,r.check_out));
  v_protected:=v_protected+v_owner_conflicts;
  v_suspicious := v_protected>0 or v_active_events=0 or exists(
    select 1 from public.calendar_conflicts where provider=p_provider
      and status='open' and conflict_kind='reservation_conflict');
  v_decision := case when v_owner_conflicts>0 then 'owner_decision_conflict'
    when v_customer_missing>0 then 'manual_customer_review_required'
    when v_active_events=0 then 'no_active_events_protected'
    when v_protected>0 and not v_baseline then 'baseline_approval_required'
    when v_protected>0 then 'independent_observations_pending'
    when v_suspicious then 'reservation_conflict_review_required'
    when v_superseded>0 then 'technical_reconciled' else 'no_changes' end;

  update public.calendar_sources
  set status = case when v_active_events=0 then 'error' else 'ok' end, last_sync = p_synced_at,
      last_successful_sync = case when v_suspicious then last_successful_sync else p_synced_at end,
      last_error = case when v_owner_conflicts>0 then 'ICAL_OWNER_DECISION_CONFLICT' when v_suspicious then 'ICAL_SUSPICIOUS_SNAPSHOT_PROTECTED' else null end,
      imported_count = jsonb_array_length(p_events), suspicious_snapshot = v_suspicious,
      reconciliation_blocked = v_suspicious or v_protected > 0,
      protected_count = v_protected, previous_active_count = v_previous_active,
      missing_count = v_missing, missing_percentage = v_missing_percentage,
      updated_at = p_synced_at
  where provider = p_provider;

  return jsonb_build_object(
    'imported', v_imported, 'updated', v_updated, 'cancelled', v_cancelled,
    'conflicts', v_conflicts, 'previousActive', v_previous_active,
    'missing', v_missing, 'missingPercentage', v_missing_percentage,
    'protected', v_protected, 'suspicious', v_suspicious, 'decision', v_decision
  );
end
$$;
revoke all on function public.sync_external_calendar(text,jsonb,timestamptz)from public,anon,authenticated;
grant execute on function public.sync_external_calendar(text,jsonb,timestamptz)to service_role;
commit;
