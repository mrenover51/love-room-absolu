-- LOCAL PREPARED INSTALL. Execute only after final production authorization.
begin;
set local lock_timeout='5s';set local statement_timeout='55s';
select pg_advisory_xact_lock(hashtext('ical:airbnb'));select pg_advisory_xact_lock(hashtext('ical:booking'));select pg_advisory_xact_lock(hashtext('absolu_reservations'));
lock table supabase_migrations.schema_migrations in share row exclusive mode;
do $ledger$ begin if current_user<>'postgres' or (select max(version)from supabase_migrations.schema_migrations) is distinct from '202612280053' then raise exception 'SIMPLE_LEDGER_OR_ROLE_CHANGED';end if;end $ledger$;
select set_config('app.simple_ledger_before',(select coalesce(jsonb_agg(to_jsonb(m)order by version),'[]')::text from supabase_migrations.schema_migrations m),true);
-- Additive iCal projection. INACTIVE; no fetch and no business backfill.
do $guard$ begin if not exists(select 1 from pg_proc where oid='admin_move_reservation(uuid,date,date)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='3256e6c068138c1ba48fc2e2f40ad0b79a55ad836d8fb2c0933dc737cf105a74') then raise exception 'SIMPLE_INPUT_CHANGED_admin_move_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='calendar_effective_reservation_ranges(reservations)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='2127d1e2d93c51af9216f27ea9f69365f07dd620e49ac51eec4b6b763fe60534') then raise exception 'SIMPLE_INPUT_CHANGED_calendar_effective_reservation_ranges';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='confirm_reservation(uuid,text,text)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='ff3fa1ef031f4eb745c34bf71542cd18c14f096836b69eabbc0ee6de29211d66') then raise exception 'SIMPLE_INPUT_CHANGED_confirm_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='create_approved_checkout_reservation(uuid,jsonb)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='543ecc504aed0e9149c3e32459fd0594f0e3172a3aa3df59ff72e1fd9890580a') then raise exception 'SIMPLE_INPUT_CHANGED_create_approved_checkout_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='create_checkout_reservation(text,date,date,text,text,text,text,integer,text,integer,integer,integer,integer,timestamp with time zone,jsonb)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='704829ca076c29ebfbc70d9f2b88d46e430426c3dd52843ae816f8e69d08b9c8') then raise exception 'SIMPLE_INPUT_CHANGED_create_checkout_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='public_availability_snapshot(date,date)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='a8c4e2391ca2937f6417c195a7d3bc06ac415de4ad57ef3b3d4022cb600988eb') then raise exception 'SIMPLE_INPUT_CHANGED_public_availability_snapshot';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='sync_external_calendar(text,jsonb,timestamp with time zone)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='86b03c6650e6d6f70f2dee2fb3350fdde1c9615dd66482f7e20ac1e1cbf299f3') then raise exception 'SIMPLE_INPUT_CHANGED_sync_external_calendar';end if;end $guard$;
CREATE OR REPLACE FUNCTION public.sync_external_calendar_legacy(p_provider text, p_events jsonb, p_synced_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
revoke all on function public.sync_external_calendar_legacy(p_provider text, p_events jsonb, p_synced_at timestamp with time zone) from public,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.calendar_effective_reservation_ranges_legacy(r reservations)
 RETURNS datemultirange
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
revoke all on function public.calendar_effective_reservation_ranges_legacy(r reservations) from public,anon,authenticated,service_role;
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

create or replace function public.calendar_effective_reservation_ranges(r public.reservations) returns datemultirange language sql stable security definer set search_path='' as $$ select case when public.calendar_object_archived('reservation',r.id) then '{}'::datemultirange else public.calendar_effective_reservation_ranges_legacy(r) end $$;
CREATE OR REPLACE FUNCTION public.create_checkout_reservation(p_reference text, p_check_in date, p_check_out date, p_first_name text, p_last_name text, p_email text, p_phone text, p_guest_count integer, p_message text, p_subtotal integer, p_extras_total integer, p_taxes integer, p_total integer, p_expires_at timestamp with time zone, p_options jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid; v_option jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  if p_check_out <= p_check_in or p_total <> p_subtotal + p_extras_total + p_taxes then raise exception 'INVALID_RESERVATION' using errcode='P0001'; end if;
  if exists(select 1 from public.blocked_dates where start_date < p_check_out and end_date > p_check_in)
    or exists(select 1 from public.calendar_active_blocks where provider in ('booking','airbnb') and status in ('confirmed','blocked') and start_date < p_check_out and end_date > p_check_in)
    or exists(select 1 from public.calendar_effective_reservations where effective_check_in < p_check_out and effective_check_out > p_check_in and
      (status='confirmed' or (status='pending_payment' and payment_expires_at > now()))) then
    raise exception 'DATES_UNAVAILABLE' using errcode='P0001';
  end if;
  insert into public.customers(firstname,lastname,email,phone,last_reservation) values(p_first_name,p_last_name,lower(p_email),p_phone,now())
    on conflict(email) do update set firstname=excluded.firstname,lastname=excluded.lastname,phone=excluded.phone,last_reservation=now();
  insert into public.reservations(reference,status,payment_status,source,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,message,subtotal,extras_total,taxes,total,currency,payment_expires_at)
  values(p_reference,'pending_payment','unpaid','direct',p_check_in,p_check_out,p_check_out-p_check_in,p_first_name,p_last_name,lower(p_email),p_phone,p_guest_count,p_message,p_subtotal,p_extras_total,p_taxes,p_total,'eur',p_expires_at) returning id into v_id;
  for v_option in select * from jsonb_array_elements(p_options) loop
    insert into public.reservation_options(reservation_id,option_key,label,quantity,price,total)
    values(v_id,v_option->>'key',v_option->>'label',(v_option->>'quantity')::integer,(v_option->>'price')::integer,(v_option->>'total')::integer);
  end loop;
  return v_id;
end $function$
;
CREATE OR REPLACE FUNCTION public.create_approved_checkout_reservation(p_request_id uuid, p_input jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  perform 1 from public.reservation_requests where id=p_request_id and statut='accepted'
    and verified_at>now()-interval '15 minutes' and verified_by is not null for update;
  if not found then raise exception 'MANUAL_APPROVAL_REQUIRED'; end if;
  perform set_config('app.approval_request_id',p_request_id::text,true);
  v_id:=public.create_checkout_reservation(
    p_input->>'p_reference',(p_input->>'p_check_in')::date,(p_input->>'p_check_out')::date,
    p_input->>'p_first_name',p_input->>'p_last_name',p_input->>'p_email',p_input->>'p_phone',
    (p_input->>'p_guest_count')::integer,p_input->>'p_message',(p_input->>'p_subtotal')::integer,
    (p_input->>'p_extras_total')::integer,(p_input->>'p_taxes')::integer,(p_input->>'p_total')::integer,
    (p_input->>'p_expires_at')::timestamptz,p_input->'p_options');
  perform set_config('app.approval_request_id','',true);
  return v_id;
end $function$
;
CREATE OR REPLACE FUNCTION public.confirm_reservation(p_reservation_id uuid, p_session_id text, p_payment_intent_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_reservation public.reservations%rowtype; v_conflict record;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  select * into v_reservation from public.reservations where id=p_reservation_id for update;
  if not found or v_reservation.status <> 'pending_payment' then return false; end if;
  if p_session_id is null or btrim(p_session_id)='' or v_reservation.stripe_checkout_session is distinct from p_session_id then raise exception 'STRIPE_SESSION_MISMATCH'; end if;
  select 'reservation'::text source,effective_check_in start_date,effective_check_out end_date into v_conflict from public.calendar_effective_reservations
  where id<>p_reservation_id and effective_check_in<v_reservation.check_out and effective_check_out>v_reservation.check_in
    and (status='confirmed' or (status='pending_payment' and payment_expires_at>now())) limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.source,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  select source::text,start_date,end_date into v_conflict from public.blocked_dates
  where start_date<v_reservation.check_out and end_date>v_reservation.check_in
    and not(source='direct' and external_uid=p_reservation_id::text) limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.source,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  select provider,start_date,end_date into v_conflict from public.calendar_active_blocks
  where provider in('booking','airbnb') and status in('confirmed','blocked')
    and start_date<v_reservation.check_out and end_date>v_reservation.check_in limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.provider,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  update public.reservations set status='confirmed',payment_status='paid',stripe_checkout_session=p_session_id,
    stripe_payment_intent=p_payment_intent_id,confirmed_at=coalesce(confirmed_at,now()),updated_at=now()
  where id=p_reservation_id and status='pending_payment';
  if found then insert into public.blocked_dates(start_date,end_date,source,external_uid,reason)
    values(v_reservation.check_in,v_reservation.check_out,'direct',p_reservation_id::text,'Réservation directe')
    on conflict(source,external_uid) do nothing;
    -- Persist the request transition and outbox in the payment transaction.
    -- A later webhook/email failure must not lose the confirmation on retry.
    update public.reservation_requests set statut='confirmed',updated_at=now()
      where id=v_reservation.approval_request_id and reservation_id=p_reservation_id
        and statut='pending_payment';
    insert into public.reservation_communications(reservation_id,type,channel,status,scheduled_for)
      values(p_reservation_id,'confirmation','email','pending',now())
      on conflict(reservation_id,type) do nothing;
    -- INSERT ... DO NOTHING changes FOUND; report the reservation transition.
    return true;
  end if;
  return false;
end $function$
;
CREATE OR REPLACE FUNCTION public.public_availability_snapshot(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_ranges jsonb; v_status jsonb; v_sync timestamptz;
begin
  if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>800 then
    raise exception 'INVALID_AVAILABILITY_PERIOD'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('start',s,'end',e)),'[]'::jsonb) into v_ranges from (
    select effective_check_in s,effective_check_out e from public.calendar_effective_reservations where ((effective_check_in<p_to and effective_check_out>p_from) or (effective_check_in<(now() at time zone 'UTC')::date+31 and effective_check_out>(now() at time zone 'UTC')::date))
      and (status='confirmed' or status='pending_payment' and payment_expires_at>now())
    union select start_date,end_date from public.blocked_dates where ((start_date<p_to and end_date>p_from) or (start_date<(now() at time zone 'UTC')::date+31 and end_date>(now() at time zone 'UTC')::date))
    union select start_date,end_date from public.calendar_active_blocks where ((start_date<p_to and end_date>p_from) or (start_date<(now() at time zone 'UTC')::date+31 and end_date>(now() at time zone 'UTC')::date))
      and provider in ('booking','airbnb') and status in ('confirmed','blocked')
    union select date_arrivee,date_depart from public.reservation_requests where ((date_arrivee<p_to and date_depart>p_from) or (date_arrivee<(now() at time zone 'UTC')::date+31 and date_depart>(now() at time zone 'UTC')::date))
      and statut='pending_payment' and expires_at>now()
  ) ranges;
  select jsonb_object_agg(provider,case when not enabled then 'not_configured'
    when status='ok' and not coalesce(suspicious_snapshot,true) then 'ok' else 'error' end),
    min(last_successful_sync) filter(where enabled) into v_status,v_sync
    from public.calendar_sources where provider in ('booking','airbnb');
  return jsonb_build_object('ranges',v_ranges,'statuses',coalesce(v_status,'{}'::jsonb),'synchronizedAt',v_sync);
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_move_reservation(p_id uuid, p_check_in date, p_check_out date)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  if p_check_out<=p_check_in then raise exception 'INVALID_RANGE' using errcode='P0001'; end if;
  if exists(select 1 from public.calendar_effective_reservations where id<>p_id and effective_check_in<p_check_out and effective_check_out>p_check_in and (status='confirmed' or (status='pending_payment' and payment_expires_at>now()))) or exists(select 1 from public.blocked_dates where start_date<p_check_out and end_date>p_check_in and not(source='direct' and external_uid=p_id::text)) or exists(select 1 from public.calendar_active_blocks where provider in('booking','airbnb') and status in('confirmed','blocked') and start_date<p_check_out and end_date>p_check_in) then raise exception 'DATES_UNAVAILABLE' using errcode='P0001'; end if;
  update public.reservations set check_in=p_check_in,check_out=p_check_out,nights=p_check_out-p_check_in,updated_at=now() where id=p_id and status in('confirmed','pending_payment');
  update public.blocked_dates set start_date=p_check_in,end_date=p_check_out where source='direct' and external_uid=p_id::text;
  return found;
end $function$
;
create or replace function public.sync_external_calendar(p_provider text,p_events jsonb,p_synced_at timestamptz default now()) returns jsonb language plpgsql security definer set search_path='' as $$ begin
 perform pg_advisory_xact_lock(hashtext('ical:'||p_provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if public.calendar_simple_enabled() then return public.sync_simple_calendar(p_provider,p_events,p_synced_at);end if;
 return public.sync_external_calendar_legacy(p_provider,p_events,p_synced_at);end $$;
create function public.calendar_occupied_union(p_from date,p_to date) returns datemultirange language sql stable security definer set search_path='' as $$
 select coalesce(range_agg(daterange(s,e,'[)')),'{}'::datemultirange)
  * datemultirange(daterange(p_from,p_to,'[)'))
 from (
  select effective_check_in s,effective_check_out e from public.calendar_effective_reservations where status='confirmed' or status='pending_payment' and payment_expires_at>now()
  union all select start_date,end_date from public.calendar_active_blocks where provider in('booking','airbnb') and status in('confirmed','blocked')
  union all select start_date,end_date from public.blocked_dates
  union all select date_arrivee,date_depart from public.reservation_requests where statut='pending_payment' and expires_at>now()
 ) q where s<p_to and e>p_from
$$;

create function public.activate_calendar_simple(p_batch uuid,p_manifest jsonb,p_admin uuid,p_authorization text)
returns jsonb language plpgsql set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare c public.calendar_simple_control%rowtype;x jsonb;r public.reservations%rowtype;b public.calendar_blocks%rowtype;
 s public.calendar_sources%rowtype;snap public.calendar_snapshot_observations%rowtype;v_uid text;v_sha text;
 v_before datemultirange;v_after datemultirange;v_real jsonb;v_technical datemultirange;v_event jsonb;v_check text;
 v_sources jsonb;v_holds jsonb;v_business text;v_hash text;v_receipt jsonb;v_actual jsonb;v_expected jsonb;
begin
 if current_user<>'postgres' or p_authorization is distinct from 'AUTHORIZE_ICAL_SIMPLE_ACTIVATION'
  or p_batch is null or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
 then raise exception 'EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('ical:booking'));
 perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 lock table public.reservations,public.calendar_blocks,public.blocked_dates,public.reservation_requests,
  public.reservation_options,public.reservation_communications,public.email_logs in share row exclusive mode;
 select * into strict c from public.calendar_simple_control where id for update;
 v_hash:=encode(sha256(convert_to(p_manifest::text,'UTF8')),'hex');
 if c.active then if c.batch_id=p_batch and c.manifest_sha256=v_hash then return c.receipt;end if;raise exception 'ICAL_SIMPLE_ALREADY_ACTIVE';end if;
 if exists(select 1 from public.calendar_technical_archive) then raise exception 'ICAL_SIMPLE_REACTIVATION_REVIEW_REQUIRED';end if;
 if jsonb_array_length(p_manifest->'reservations')<>22 or jsonb_array_length(p_manifest->'blocks') is distinct from (p_manifest->>'expectedBlockCount')::integer
   or (p_manifest->>'expectedBlockCount')::integer not between 224 and 260 or (p_manifest->>'historicalIdentities')::integer is distinct from 224
   or jsonb_array_length(p_manifest->'snapshots')<>2 or p_manifest->>'horizonStart' is null or p_manifest->>'horizonEnd' is null
   then raise exception 'ICAL_SIMPLE_MANIFEST_INCOMPLETE';end if;
 v_before:=public.calendar_occupied_union((p_manifest->>'horizonStart')::date,(p_manifest->>'horizonEnd')::date);
 select jsonb_agg(to_jsonb(cs) order by cs.provider) into v_sources from public.calendar_sources cs where cs.provider in('booking','airbnb');
 select coalesce(jsonb_agg(to_jsonb(h)order by h.id),'[]') into v_holds from public.blocked_dates h;
 -- Hash ALL pre-existing business rows, not just the artificial rows.
 select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t)order by t.id),'[]')::text,'UTF8')),'hex')into v_business from public.reservations t;
 for x in select value from jsonb_array_elements(p_manifest->'reservations') loop
  select * into strict r from public.reservations where id=(x->>'id')::uuid for update;
  if r.provider is distinct from x->>'provider' or r.source::text is distinct from r.provider
   or encode(sha256(convert_to(r.ical_uid,'UTF8')),'hex') is distinct from x->>'uidSha256'
   or r.check_in::text is distinct from x->>'start' or r.check_out::text is distinct from x->>'end'
   or r.status::text is distinct from x->>'status' or r.updated_at is distinct from (x->>'updatedAt')::timestamptz
   or r.ical_identity_kind is distinct from x->>'kind' or r.reference not like 'EXT-%' or r.guest_email not like '%@invalid.local'
   or r.subtotal<>0 or r.extras_total<>0 or r.taxes<>0 or r.total<>0 or r.approval_request_id is not null
   or r.stripe_checkout_session is not null or r.stripe_payment_intent is not null or r.stripe_checkout_session_id is not null or r.stripe_payment_intent_id is not null
   or exists(select 1 from public.reservation_requests where reservation_id=r.id)
   or exists(select 1 from public.reservation_options where reservation_id=r.id)
   or exists(select 1 from public.reservation_communications where reservation_id=r.id)
   or exists(select 1 from public.email_logs where reservation_id=r.id)
   or exists(select 1 from public.blocked_dates where source='direct' and external_uid=r.id::text)
   or not exists(select 1 from public.calendar_blocks k where k.provider=r.provider and k.ical_uid=r.ical_uid and k.summary ~* '\mnot\s+available\M')
  then raise exception 'ICAL_SIMPLE_RESERVATION_DEPENDENCY_OR_STATE_%',r.id;end if;
  insert into public.calendar_technical_archive(kind,object_id,batch_id,before_state)values('reservation',r.id,p_batch,to_jsonb(r));
 end loop;
 for x in select value from jsonb_array_elements(p_manifest->'blocks') loop
  select * into strict b from public.calendar_blocks where id=(x->>'id')::uuid for update;
  if b.provider is distinct from x->>'provider' or encode(sha256(convert_to(b.ical_uid,'UTF8')),'hex') is distinct from x->>'uidSha256'
   or b.start_date::text is distinct from x->>'start' or b.end_date::text is distinct from x->>'end'
   or b.status is distinct from x->>'status' or b.object_kind is distinct from x->>'kind'
   or b.reconciliation_state is distinct from x->>'state' or b.last_sync is distinct from (x->>'lastSync')::timestamptz
   or encode(sha256(convert_to(b.summary,'UTF8')),'hex') is distinct from x->>'summarySha256'
   or b.summary !~* '\mnot\s+available\M'
   or exists(select 1 from public.reservations t where t.provider=b.provider and t.ical_uid=b.ical_uid and t.status<>'cancelled'
      and not exists(select 1 from public.calendar_technical_archive a where a.kind='reservation' and a.object_id=t.id))
  then raise exception 'ICAL_SIMPLE_BLOCK_DEPENDENCY_OR_STATE_%',b.id;end if;
  insert into public.calendar_technical_archive(kind,object_id,batch_id,before_state)values('block',b.id,p_batch,to_jsonb(b));
 end loop;
 -- Only conflicts whose TWO reservation endpoints are proven archived artifacts.
 insert into public.calendar_technical_archive(kind,object_id,batch_id,before_state)
 select 'conflict',k.id,p_batch,to_jsonb(k) from public.calendar_conflicts k
 where k.conflict_kind='legacy_unclassified'
 and exists(select 1 from public.calendar_technical_archive a where a.kind='reservation' and a.object_id=k.primary_reservation_id)
 and exists(select 1 from public.calendar_technical_archive a where a.kind='reservation' and a.object_id=k.conflicting_reservation_id);
 for x in select value from jsonb_array_elements(p_manifest->'snapshots') loop
  select * into strict s from public.calendar_sources where provider=x->>'provider' and enabled for update;
  v_sha:=encode(sha256(convert_to(btrim(s.import_url),'UTF8')),'hex');
  if v_sha is distinct from x->>'sourceSha256' then raise exception 'ICAL_SIMPLE_SOURCE_CHANGED';end if;
  select * into strict snap from public.calendar_snapshot_observations where provider=s.provider and source_fingerprint=v_sha order by last_seen_at desc,observed_at desc limit 1;
  select jsonb_agg(y order by y->>'uidSha256') into v_actual from
   (select jsonb_build_object('uidSha256',encode(sha256(convert_to(e->>'uid','UTF8')),'hex'),'start',e->>'start','end',e->>'end','kind',e->>'kind','cancelled',coalesce((e->>'cancelled')::boolean,false))y from jsonb_array_elements(snap.events)e)z;
  select jsonb_agg(value order by value->>'uidSha256')into v_expected from jsonb_array_elements(x->'events');
  if snap.observed_at is distinct from (x->>'observedAt')::timestamptz or snap.last_seen_at is distinct from (x->>'lastSeenAt')::timestamptz
    or snap.last_seen_at<clock_timestamp()-interval '36 hours' or s.last_sync is distinct from snap.last_seen_at or v_actual is distinct from v_expected
  then raise exception 'ICAL_SIMPLE_SNAPSHOT_CHANGED_OR_STALE_%',s.provider;end if;
  v_real:='[]';v_technical:='{}';
  for v_event in select value from jsonb_array_elements(snap.events) loop
   v_check:=public.guard_calendar_owner_decision(s.provider,v_event,v_sha,snap.last_seen_at);
   if v_check='conflict' then raise exception 'ICAL_SIMPLE_OWNER_DECISION_CONFLICT';end if;
   if v_check<>'applied' and not(v_event->>'cancelled')::boolean then
    if v_event->>'kind'='block' then
     v_technical:=v_technical+datemultirange(daterange((v_event->>'start')::date,(v_event->>'end')::date,'[)'));
    else
     v_real:=v_real||jsonb_build_array(jsonb_build_object('uid',v_event->>'uid','start',v_event->>'start','end',v_event->>'end'));
    end if;
   end if;
  end loop;
  insert into public.calendar_simple_state(provider,source_sha256,technical_ranges,reservation_events,previous_technical_ranges,previous_observed_at,last_observed_at)
  values(s.provider,v_sha,v_technical,v_real,v_technical,snap.last_seen_at,snap.last_seen_at);
 end loop;
 insert into public.calendar_simple_holds(provider,start_date,end_date,evidence_ref)
 values('booking','2026-12-28','2026-12-31','Inherited occupation from archived long technical import, including the comparison baseline day; no commercial opening authorized');
 update public.calendar_simple_control set active=true,batch_id=p_batch,manifest_sha256=v_hash,activated_at=clock_timestamp(),
   horizon_start=(p_manifest->>'horizonStart')::date,horizon_end=(p_manifest->>'horizonEnd')::date,source_before=v_sources where id;
 v_after:=public.calendar_occupied_union((p_manifest->>'horizonStart')::date,(p_manifest->>'horizonEnd')::date);
 if v_before is distinct from v_after then raise exception 'ICAL_SIMPLE_AVAILABILITY_CHANGED' using detail=jsonb_build_object('newlyOpened',(v_before-v_after)::text,'newlyClosed',(v_after-v_before)::text)::text;end if;
 if v_holds is distinct from (select coalesce(jsonb_agg(to_jsonb(h)order by id),'[]')from public.blocked_dates h)
   or v_business is distinct from(select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t)order by id),'[]')::text,'UTF8')),'hex')from public.reservations t)
 then raise exception 'ICAL_SIMPLE_BUSINESS_STATE_CHANGED';end if;
 -- A proven rebuild is audited separately; never fabricate a download/healthy timestamp.
 update public.calendar_sources set suspicious_snapshot=false,reconciliation_blocked=false,protected_count=0,
  missing_count=0,missing_percentage=0,last_error=null,status='ok',updated_at=clock_timestamp()where provider in('booking','airbnb');
 v_receipt:=jsonb_build_object('batchId',p_batch,'manifestSha256',v_hash,'occupiedBefore',v_before::text,'occupiedAfter',v_after::text,
  'newlyOpened','{}','newlyClosed','{}','archivedReservations',22,'archivedBlocks',jsonb_array_length(p_manifest->'blocks'),'businessRowsUnchanged',true,'downloads',0);
 update public.calendar_simple_control set receipt=v_receipt where id;
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values('booking',p_batch,'simple_calendar_activated','{}',v_receipt,p_admin);
 return v_receipt;
end $$;

create function public.rollback_calendar_simple(p_batch uuid,p_admin uuid,p_authorization text) returns jsonb
language plpgsql set search_path='' as $$
declare c public.calendar_simple_control%rowtype;v_before datemultirange;v_after datemultirange;
begin
 if current_user<>'postgres' or p_authorization is distinct from 'AUTHORIZE_ICAL_SIMPLE_ROLLBACK'
  or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner') then raise exception 'EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('ical:booking'));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 select * into strict c from public.calendar_simple_control where id for update;
 if c.batch_id is distinct from p_batch then raise exception 'ICAL_SIMPLE_ROLLBACK_BATCH_MISMATCH';end if;
 if not c.active then return jsonb_build_object('alreadyInactive',true);end if;
 if exists(select 1 from public.calendar_technical_archive a join public.reservations r on a.kind='reservation' and a.object_id=r.id where a.before_state is distinct from to_jsonb(r))
 or exists(select 1 from public.calendar_technical_archive a join public.calendar_blocks b on a.kind='block' and a.object_id=b.id where a.before_state is distinct from to_jsonb(b))
 then raise exception 'ICAL_SIMPLE_ARCHIVE_CHANGED';end if;
 v_before:=public.calendar_occupied_union(current_date,'9999-12-31');
 update public.calendar_simple_control set active=false where id;
 v_after:=public.calendar_occupied_union(current_date,'9999-12-31');
 if v_before-v_after<>'{}'::datemultirange then raise exception 'ICAL_SIMPLE_ROLLBACK_WOULD_RELEASE_NEW_OCCUPATION';end if;
 update public.calendar_sources set status='error',suspicious_snapshot=true,reconciliation_blocked=true,
  last_error='ICAL_MODE_ROLLED_BACK_REVIEW_REQUIRED',updated_at=clock_timestamp()
 where provider in('booking','airbnb');
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values('booking',p_batch,'simple_calendar_rolled_back','{}',jsonb_build_object('preservedBusinessData',true),p_admin);
 return jsonb_build_object('active',false,'preservedBusinessData',true);
end $$;

-- Exceptional source-wide TECHNICAL change only. Missing real events are never released here.
create function public.review_calendar_simple_technical(p_provider text,p_candidate_sha256 text,p_admin uuid,p_evidence text,p_authorization text)
returns jsonb language plpgsql set search_path='' set timezone='UTC' as $$
declare s public.calendar_simple_state%rowtype;v_new datemultirange;v_before datemultirange;v_receipt jsonb;
begin
 if current_user<>'postgres' or p_authorization is distinct from 'AUTHORIZE_ICAL_TECHNICAL_REVIEW'
  or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
  or length(btrim(p_evidence))<40 or p_evidence is null then raise exception 'EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtext('ical:'||p_provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 select * into strict s from public.calendar_simple_state where provider=p_provider for update;
 if not public.calendar_simple_enabled() or s.candidate is null
  or s.candidate_reason not in('technical_variation_review','independent_snapshot_pending')
  or encode(sha256(convert_to(s.candidate::text,'UTF8')),'hex') is distinct from p_candidate_sha256
  or s.source_sha256 is distinct from(select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex')from public.calendar_sources where provider=p_provider and enabled)
 then raise exception 'ICAL_TECHNICAL_CANDIDATE_CHANGED_OR_NOT_REVIEWABLE';end if;
 select coalesce(range_agg(daterange(greatest((e->>'start')::date,current_date),(e->>'end')::date,'[)')),'{}')into v_new
 from jsonb_array_elements(s.candidate)e where e->>'kind'='block' and not(e->>'cancelled')::boolean and (e->>'end')::date>current_date;
 v_before:=s.technical_ranges;
 update public.calendar_simple_state set technical_ranges=v_new,candidate=null,candidate_reason=null where provider=p_provider;
 -- A decision is not a download and must not fabricate a healthy-sync date.
 update public.calendar_sources set suspicious_snapshot=false,reconciliation_blocked=false,protected_count=0,missing_count=0,
  missing_percentage=0,last_error=null,updated_at=clock_timestamp()where provider=p_provider;
 v_receipt:=jsonb_build_object('candidateSha256',p_candidate_sha256,'technicalBefore',v_before::text,'technicalAfter',v_new::text,'proof',p_evidence,'businessRowsChanged',0,'downloads',0);
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values(p_provider,(select batch_id from public.calendar_simple_control where id),'simple_technical_review',jsonb_build_object('technicalRanges',v_before::text),v_receipt,p_admin);
 return v_receipt;
end $$;
revoke all on function public.calendar_occupied_union(date,date),public.activate_calendar_simple(uuid,jsonb,uuid,text),public.rollback_calendar_simple(uuid,uuid,text)from public,anon,authenticated,service_role;
revoke all on function public.review_calendar_simple_technical(text,text,uuid,text,text)from public,anon,authenticated,service_role;


insert into supabase_migrations.schema_migrations(version,name,statements)values('202612290054','simple_ical_projection',array[$simple_ddl$-- Additive iCal projection. INACTIVE; no fetch and no business backfill.
do $guard$ begin if not exists(select 1 from pg_proc where oid='admin_move_reservation(uuid,date,date)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='3256e6c068138c1ba48fc2e2f40ad0b79a55ad836d8fb2c0933dc737cf105a74') then raise exception 'SIMPLE_INPUT_CHANGED_admin_move_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='calendar_effective_reservation_ranges(reservations)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='2127d1e2d93c51af9216f27ea9f69365f07dd620e49ac51eec4b6b763fe60534') then raise exception 'SIMPLE_INPUT_CHANGED_calendar_effective_reservation_ranges';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='confirm_reservation(uuid,text,text)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='ff3fa1ef031f4eb745c34bf71542cd18c14f096836b69eabbc0ee6de29211d66') then raise exception 'SIMPLE_INPUT_CHANGED_confirm_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='create_approved_checkout_reservation(uuid,jsonb)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='543ecc504aed0e9149c3e32459fd0594f0e3172a3aa3df59ff72e1fd9890580a') then raise exception 'SIMPLE_INPUT_CHANGED_create_approved_checkout_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='create_checkout_reservation(text,date,date,text,text,text,text,integer,text,integer,integer,integer,integer,timestamp with time zone,jsonb)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='704829ca076c29ebfbc70d9f2b88d46e430426c3dd52843ae816f8e69d08b9c8') then raise exception 'SIMPLE_INPUT_CHANGED_create_checkout_reservation';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='public_availability_snapshot(date,date)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='a8c4e2391ca2937f6417c195a7d3bc06ac415de4ad57ef3b3d4022cb600988eb') then raise exception 'SIMPLE_INPUT_CHANGED_public_availability_snapshot';end if;end $guard$;
do $guard$ begin if not exists(select 1 from pg_proc where oid='sync_external_calendar(text,jsonb,timestamp with time zone)'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='86b03c6650e6d6f70f2dee2fb3350fdde1c9615dd66482f7e20ac1e1cbf299f3') then raise exception 'SIMPLE_INPUT_CHANGED_sync_external_calendar';end if;end $guard$;
CREATE OR REPLACE FUNCTION public.sync_external_calendar_legacy(p_provider text, p_events jsonb, p_synced_at timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
revoke all on function public.sync_external_calendar_legacy(p_provider text, p_events jsonb, p_synced_at timestamp with time zone) from public,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION public.calendar_effective_reservation_ranges_legacy(r reservations)
 RETURNS datemultirange
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$
;
revoke all on function public.calendar_effective_reservation_ranges_legacy(r reservations) from public,anon,authenticated,service_role;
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

create or replace function public.calendar_effective_reservation_ranges(r public.reservations) returns datemultirange language sql stable security definer set search_path='' as $$ select case when public.calendar_object_archived('reservation',r.id) then '{}'::datemultirange else public.calendar_effective_reservation_ranges_legacy(r) end $$;
CREATE OR REPLACE FUNCTION public.create_checkout_reservation(p_reference text, p_check_in date, p_check_out date, p_first_name text, p_last_name text, p_email text, p_phone text, p_guest_count integer, p_message text, p_subtotal integer, p_extras_total integer, p_taxes integer, p_total integer, p_expires_at timestamp with time zone, p_options jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid; v_option jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  if p_check_out <= p_check_in or p_total <> p_subtotal + p_extras_total + p_taxes then raise exception 'INVALID_RESERVATION' using errcode='P0001'; end if;
  if exists(select 1 from public.blocked_dates where start_date < p_check_out and end_date > p_check_in)
    or exists(select 1 from public.calendar_active_blocks where provider in ('booking','airbnb') and status in ('confirmed','blocked') and start_date < p_check_out and end_date > p_check_in)
    or exists(select 1 from public.calendar_effective_reservations where effective_check_in < p_check_out and effective_check_out > p_check_in and
      (status='confirmed' or (status='pending_payment' and payment_expires_at > now()))) then
    raise exception 'DATES_UNAVAILABLE' using errcode='P0001';
  end if;
  insert into public.customers(firstname,lastname,email,phone,last_reservation) values(p_first_name,p_last_name,lower(p_email),p_phone,now())
    on conflict(email) do update set firstname=excluded.firstname,lastname=excluded.lastname,phone=excluded.phone,last_reservation=now();
  insert into public.reservations(reference,status,payment_status,source,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,message,subtotal,extras_total,taxes,total,currency,payment_expires_at)
  values(p_reference,'pending_payment','unpaid','direct',p_check_in,p_check_out,p_check_out-p_check_in,p_first_name,p_last_name,lower(p_email),p_phone,p_guest_count,p_message,p_subtotal,p_extras_total,p_taxes,p_total,'eur',p_expires_at) returning id into v_id;
  for v_option in select * from jsonb_array_elements(p_options) loop
    insert into public.reservation_options(reservation_id,option_key,label,quantity,price,total)
    values(v_id,v_option->>'key',v_option->>'label',(v_option->>'quantity')::integer,(v_option->>'price')::integer,(v_option->>'total')::integer);
  end loop;
  return v_id;
end $function$
;
CREATE OR REPLACE FUNCTION public.create_approved_checkout_reservation(p_request_id uuid, p_input jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  perform 1 from public.reservation_requests where id=p_request_id and statut='accepted'
    and verified_at>now()-interval '15 minutes' and verified_by is not null for update;
  if not found then raise exception 'MANUAL_APPROVAL_REQUIRED'; end if;
  perform set_config('app.approval_request_id',p_request_id::text,true);
  v_id:=public.create_checkout_reservation(
    p_input->>'p_reference',(p_input->>'p_check_in')::date,(p_input->>'p_check_out')::date,
    p_input->>'p_first_name',p_input->>'p_last_name',p_input->>'p_email',p_input->>'p_phone',
    (p_input->>'p_guest_count')::integer,p_input->>'p_message',(p_input->>'p_subtotal')::integer,
    (p_input->>'p_extras_total')::integer,(p_input->>'p_taxes')::integer,(p_input->>'p_total')::integer,
    (p_input->>'p_expires_at')::timestamptz,p_input->'p_options');
  perform set_config('app.approval_request_id','',true);
  return v_id;
end $function$
;
CREATE OR REPLACE FUNCTION public.confirm_reservation(p_reservation_id uuid, p_session_id text, p_payment_intent_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_reservation public.reservations%rowtype; v_conflict record;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  select * into v_reservation from public.reservations where id=p_reservation_id for update;
  if not found or v_reservation.status <> 'pending_payment' then return false; end if;
  if p_session_id is null or btrim(p_session_id)='' or v_reservation.stripe_checkout_session is distinct from p_session_id then raise exception 'STRIPE_SESSION_MISMATCH'; end if;
  select 'reservation'::text source,effective_check_in start_date,effective_check_out end_date into v_conflict from public.calendar_effective_reservations
  where id<>p_reservation_id and effective_check_in<v_reservation.check_out and effective_check_out>v_reservation.check_in
    and (status='confirmed' or (status='pending_payment' and payment_expires_at>now())) limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.source,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  select source::text,start_date,end_date into v_conflict from public.blocked_dates
  where start_date<v_reservation.check_out and end_date>v_reservation.check_in
    and not(source='direct' and external_uid=p_reservation_id::text) limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.source,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  select provider,start_date,end_date into v_conflict from public.calendar_active_blocks
  where provider in('booking','airbnb') and status in('confirmed','blocked')
    and start_date<v_reservation.check_out and end_date>v_reservation.check_in limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.provider,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  update public.reservations set status='confirmed',payment_status='paid',stripe_checkout_session=p_session_id,
    stripe_payment_intent=p_payment_intent_id,confirmed_at=coalesce(confirmed_at,now()),updated_at=now()
  where id=p_reservation_id and status='pending_payment';
  if found then insert into public.blocked_dates(start_date,end_date,source,external_uid,reason)
    values(v_reservation.check_in,v_reservation.check_out,'direct',p_reservation_id::text,'Réservation directe')
    on conflict(source,external_uid) do nothing;
    -- Persist the request transition and outbox in the payment transaction.
    -- A later webhook/email failure must not lose the confirmation on retry.
    update public.reservation_requests set statut='confirmed',updated_at=now()
      where id=v_reservation.approval_request_id and reservation_id=p_reservation_id
        and statut='pending_payment';
    insert into public.reservation_communications(reservation_id,type,channel,status,scheduled_for)
      values(p_reservation_id,'confirmation','email','pending',now())
      on conflict(reservation_id,type) do nothing;
    -- INSERT ... DO NOTHING changes FOUND; report the reservation transition.
    return true;
  end if;
  return false;
end $function$
;
CREATE OR REPLACE FUNCTION public.public_availability_snapshot(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_ranges jsonb; v_status jsonb; v_sync timestamptz;
begin
  if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>800 then
    raise exception 'INVALID_AVAILABILITY_PERIOD'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('start',s,'end',e)),'[]'::jsonb) into v_ranges from (
    select effective_check_in s,effective_check_out e from public.calendar_effective_reservations where ((effective_check_in<p_to and effective_check_out>p_from) or (effective_check_in<(now() at time zone 'UTC')::date+31 and effective_check_out>(now() at time zone 'UTC')::date))
      and (status='confirmed' or status='pending_payment' and payment_expires_at>now())
    union select start_date,end_date from public.blocked_dates where ((start_date<p_to and end_date>p_from) or (start_date<(now() at time zone 'UTC')::date+31 and end_date>(now() at time zone 'UTC')::date))
    union select start_date,end_date from public.calendar_active_blocks where ((start_date<p_to and end_date>p_from) or (start_date<(now() at time zone 'UTC')::date+31 and end_date>(now() at time zone 'UTC')::date))
      and provider in ('booking','airbnb') and status in ('confirmed','blocked')
    union select date_arrivee,date_depart from public.reservation_requests where ((date_arrivee<p_to and date_depart>p_from) or (date_arrivee<(now() at time zone 'UTC')::date+31 and date_depart>(now() at time zone 'UTC')::date))
      and statut='pending_payment' and expires_at>now()
  ) ranges;
  select jsonb_object_agg(provider,case when not enabled then 'not_configured'
    when status='ok' and not coalesce(suspicious_snapshot,true) then 'ok' else 'error' end),
    min(last_successful_sync) filter(where enabled) into v_status,v_sync
    from public.calendar_sources where provider in ('booking','airbnb');
  return jsonb_build_object('ranges',v_ranges,'statuses',coalesce(v_status,'{}'::jsonb),'synchronizedAt',v_sync);
end $function$
;
CREATE OR REPLACE FUNCTION public.admin_move_reservation(p_id uuid, p_check_in date, p_check_out date)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  if p_check_out<=p_check_in then raise exception 'INVALID_RANGE' using errcode='P0001'; end if;
  if exists(select 1 from public.calendar_effective_reservations where id<>p_id and effective_check_in<p_check_out and effective_check_out>p_check_in and (status='confirmed' or (status='pending_payment' and payment_expires_at>now()))) or exists(select 1 from public.blocked_dates where start_date<p_check_out and end_date>p_check_in and not(source='direct' and external_uid=p_id::text)) or exists(select 1 from public.calendar_active_blocks where provider in('booking','airbnb') and status in('confirmed','blocked') and start_date<p_check_out and end_date>p_check_in) then raise exception 'DATES_UNAVAILABLE' using errcode='P0001'; end if;
  update public.reservations set check_in=p_check_in,check_out=p_check_out,nights=p_check_out-p_check_in,updated_at=now() where id=p_id and status in('confirmed','pending_payment');
  update public.blocked_dates set start_date=p_check_in,end_date=p_check_out where source='direct' and external_uid=p_id::text;
  return found;
end $function$
;
create or replace function public.sync_external_calendar(p_provider text,p_events jsonb,p_synced_at timestamptz default now()) returns jsonb language plpgsql security definer set search_path='' as $$ begin
 perform pg_advisory_xact_lock(hashtext('ical:'||p_provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if public.calendar_simple_enabled() then return public.sync_simple_calendar(p_provider,p_events,p_synced_at);end if;
 return public.sync_external_calendar_legacy(p_provider,p_events,p_synced_at);end $$;
create function public.calendar_occupied_union(p_from date,p_to date) returns datemultirange language sql stable security definer set search_path='' as $$
 select coalesce(range_agg(daterange(s,e,'[)')),'{}'::datemultirange)
  * datemultirange(daterange(p_from,p_to,'[)'))
 from (
  select effective_check_in s,effective_check_out e from public.calendar_effective_reservations where status='confirmed' or status='pending_payment' and payment_expires_at>now()
  union all select start_date,end_date from public.calendar_active_blocks where provider in('booking','airbnb') and status in('confirmed','blocked')
  union all select start_date,end_date from public.blocked_dates
  union all select date_arrivee,date_depart from public.reservation_requests where statut='pending_payment' and expires_at>now()
 ) q where s<p_to and e>p_from
$$;

create function public.activate_calendar_simple(p_batch uuid,p_manifest jsonb,p_admin uuid,p_authorization text)
returns jsonb language plpgsql set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare c public.calendar_simple_control%rowtype;x jsonb;r public.reservations%rowtype;b public.calendar_blocks%rowtype;
 s public.calendar_sources%rowtype;snap public.calendar_snapshot_observations%rowtype;v_uid text;v_sha text;
 v_before datemultirange;v_after datemultirange;v_real jsonb;v_technical datemultirange;v_event jsonb;v_check text;
 v_sources jsonb;v_holds jsonb;v_business text;v_hash text;v_receipt jsonb;v_actual jsonb;v_expected jsonb;
begin
 if current_user<>'postgres' or p_authorization is distinct from 'AUTHORIZE_ICAL_SIMPLE_ACTIVATION'
  or p_batch is null or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
 then raise exception 'EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('ical:booking'));
 perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 lock table public.reservations,public.calendar_blocks,public.blocked_dates,public.reservation_requests,
  public.reservation_options,public.reservation_communications,public.email_logs in share row exclusive mode;
 select * into strict c from public.calendar_simple_control where id for update;
 v_hash:=encode(sha256(convert_to(p_manifest::text,'UTF8')),'hex');
 if c.active then if c.batch_id=p_batch and c.manifest_sha256=v_hash then return c.receipt;end if;raise exception 'ICAL_SIMPLE_ALREADY_ACTIVE';end if;
 if exists(select 1 from public.calendar_technical_archive) then raise exception 'ICAL_SIMPLE_REACTIVATION_REVIEW_REQUIRED';end if;
 if jsonb_array_length(p_manifest->'reservations')<>22 or jsonb_array_length(p_manifest->'blocks') is distinct from (p_manifest->>'expectedBlockCount')::integer
   or (p_manifest->>'expectedBlockCount')::integer not between 224 and 260 or (p_manifest->>'historicalIdentities')::integer is distinct from 224
   or jsonb_array_length(p_manifest->'snapshots')<>2 or p_manifest->>'horizonStart' is null or p_manifest->>'horizonEnd' is null
   then raise exception 'ICAL_SIMPLE_MANIFEST_INCOMPLETE';end if;
 v_before:=public.calendar_occupied_union((p_manifest->>'horizonStart')::date,(p_manifest->>'horizonEnd')::date);
 select jsonb_agg(to_jsonb(cs) order by cs.provider) into v_sources from public.calendar_sources cs where cs.provider in('booking','airbnb');
 select coalesce(jsonb_agg(to_jsonb(h)order by h.id),'[]') into v_holds from public.blocked_dates h;
 -- Hash ALL pre-existing business rows, not just the artificial rows.
 select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t)order by t.id),'[]')::text,'UTF8')),'hex')into v_business from public.reservations t;
 for x in select value from jsonb_array_elements(p_manifest->'reservations') loop
  select * into strict r from public.reservations where id=(x->>'id')::uuid for update;
  if r.provider is distinct from x->>'provider' or r.source::text is distinct from r.provider
   or encode(sha256(convert_to(r.ical_uid,'UTF8')),'hex') is distinct from x->>'uidSha256'
   or r.check_in::text is distinct from x->>'start' or r.check_out::text is distinct from x->>'end'
   or r.status::text is distinct from x->>'status' or r.updated_at is distinct from (x->>'updatedAt')::timestamptz
   or r.ical_identity_kind is distinct from x->>'kind' or r.reference not like 'EXT-%' or r.guest_email not like '%@invalid.local'
   or r.subtotal<>0 or r.extras_total<>0 or r.taxes<>0 or r.total<>0 or r.approval_request_id is not null
   or r.stripe_checkout_session is not null or r.stripe_payment_intent is not null or r.stripe_checkout_session_id is not null or r.stripe_payment_intent_id is not null
   or exists(select 1 from public.reservation_requests where reservation_id=r.id)
   or exists(select 1 from public.reservation_options where reservation_id=r.id)
   or exists(select 1 from public.reservation_communications where reservation_id=r.id)
   or exists(select 1 from public.email_logs where reservation_id=r.id)
   or exists(select 1 from public.blocked_dates where source='direct' and external_uid=r.id::text)
   or not exists(select 1 from public.calendar_blocks k where k.provider=r.provider and k.ical_uid=r.ical_uid and k.summary ~* '\mnot\s+available\M')
  then raise exception 'ICAL_SIMPLE_RESERVATION_DEPENDENCY_OR_STATE_%',r.id;end if;
  insert into public.calendar_technical_archive(kind,object_id,batch_id,before_state)values('reservation',r.id,p_batch,to_jsonb(r));
 end loop;
 for x in select value from jsonb_array_elements(p_manifest->'blocks') loop
  select * into strict b from public.calendar_blocks where id=(x->>'id')::uuid for update;
  if b.provider is distinct from x->>'provider' or encode(sha256(convert_to(b.ical_uid,'UTF8')),'hex') is distinct from x->>'uidSha256'
   or b.start_date::text is distinct from x->>'start' or b.end_date::text is distinct from x->>'end'
   or b.status is distinct from x->>'status' or b.object_kind is distinct from x->>'kind'
   or b.reconciliation_state is distinct from x->>'state' or b.last_sync is distinct from (x->>'lastSync')::timestamptz
   or encode(sha256(convert_to(b.summary,'UTF8')),'hex') is distinct from x->>'summarySha256'
   or b.summary !~* '\mnot\s+available\M'
   or exists(select 1 from public.reservations t where t.provider=b.provider and t.ical_uid=b.ical_uid and t.status<>'cancelled'
      and not exists(select 1 from public.calendar_technical_archive a where a.kind='reservation' and a.object_id=t.id))
  then raise exception 'ICAL_SIMPLE_BLOCK_DEPENDENCY_OR_STATE_%',b.id;end if;
  insert into public.calendar_technical_archive(kind,object_id,batch_id,before_state)values('block',b.id,p_batch,to_jsonb(b));
 end loop;
 -- Only conflicts whose TWO reservation endpoints are proven archived artifacts.
 insert into public.calendar_technical_archive(kind,object_id,batch_id,before_state)
 select 'conflict',k.id,p_batch,to_jsonb(k) from public.calendar_conflicts k
 where k.conflict_kind='legacy_unclassified'
 and exists(select 1 from public.calendar_technical_archive a where a.kind='reservation' and a.object_id=k.primary_reservation_id)
 and exists(select 1 from public.calendar_technical_archive a where a.kind='reservation' and a.object_id=k.conflicting_reservation_id);
 for x in select value from jsonb_array_elements(p_manifest->'snapshots') loop
  select * into strict s from public.calendar_sources where provider=x->>'provider' and enabled for update;
  v_sha:=encode(sha256(convert_to(btrim(s.import_url),'UTF8')),'hex');
  if v_sha is distinct from x->>'sourceSha256' then raise exception 'ICAL_SIMPLE_SOURCE_CHANGED';end if;
  select * into strict snap from public.calendar_snapshot_observations where provider=s.provider and source_fingerprint=v_sha order by last_seen_at desc,observed_at desc limit 1;
  select jsonb_agg(y order by y->>'uidSha256') into v_actual from
   (select jsonb_build_object('uidSha256',encode(sha256(convert_to(e->>'uid','UTF8')),'hex'),'start',e->>'start','end',e->>'end','kind',e->>'kind','cancelled',coalesce((e->>'cancelled')::boolean,false))y from jsonb_array_elements(snap.events)e)z;
  select jsonb_agg(value order by value->>'uidSha256')into v_expected from jsonb_array_elements(x->'events');
  if snap.observed_at is distinct from (x->>'observedAt')::timestamptz or snap.last_seen_at is distinct from (x->>'lastSeenAt')::timestamptz
    or snap.last_seen_at<clock_timestamp()-interval '36 hours' or s.last_sync is distinct from snap.last_seen_at or v_actual is distinct from v_expected
  then raise exception 'ICAL_SIMPLE_SNAPSHOT_CHANGED_OR_STALE_%',s.provider;end if;
  v_real:='[]';v_technical:='{}';
  for v_event in select value from jsonb_array_elements(snap.events) loop
   v_check:=public.guard_calendar_owner_decision(s.provider,v_event,v_sha,snap.last_seen_at);
   if v_check='conflict' then raise exception 'ICAL_SIMPLE_OWNER_DECISION_CONFLICT';end if;
   if v_check<>'applied' and not(v_event->>'cancelled')::boolean then
    if v_event->>'kind'='block' then
     v_technical:=v_technical+datemultirange(daterange((v_event->>'start')::date,(v_event->>'end')::date,'[)'));
    else
     v_real:=v_real||jsonb_build_array(jsonb_build_object('uid',v_event->>'uid','start',v_event->>'start','end',v_event->>'end'));
    end if;
   end if;
  end loop;
  insert into public.calendar_simple_state(provider,source_sha256,technical_ranges,reservation_events,previous_technical_ranges,previous_observed_at,last_observed_at)
  values(s.provider,v_sha,v_technical,v_real,v_technical,snap.last_seen_at,snap.last_seen_at);
 end loop;
 insert into public.calendar_simple_holds(provider,start_date,end_date,evidence_ref)
 values('booking','2026-12-28','2026-12-31','Inherited occupation from archived long technical import, including the comparison baseline day; no commercial opening authorized');
 update public.calendar_simple_control set active=true,batch_id=p_batch,manifest_sha256=v_hash,activated_at=clock_timestamp(),
   horizon_start=(p_manifest->>'horizonStart')::date,horizon_end=(p_manifest->>'horizonEnd')::date,source_before=v_sources where id;
 v_after:=public.calendar_occupied_union((p_manifest->>'horizonStart')::date,(p_manifest->>'horizonEnd')::date);
 if v_before is distinct from v_after then raise exception 'ICAL_SIMPLE_AVAILABILITY_CHANGED' using detail=jsonb_build_object('newlyOpened',(v_before-v_after)::text,'newlyClosed',(v_after-v_before)::text)::text;end if;
 if v_holds is distinct from (select coalesce(jsonb_agg(to_jsonb(h)order by id),'[]')from public.blocked_dates h)
   or v_business is distinct from(select encode(sha256(convert_to(coalesce(jsonb_agg(to_jsonb(t)order by id),'[]')::text,'UTF8')),'hex')from public.reservations t)
 then raise exception 'ICAL_SIMPLE_BUSINESS_STATE_CHANGED';end if;
 -- A proven rebuild is audited separately; never fabricate a download/healthy timestamp.
 update public.calendar_sources set suspicious_snapshot=false,reconciliation_blocked=false,protected_count=0,
  missing_count=0,missing_percentage=0,last_error=null,status='ok',updated_at=clock_timestamp()where provider in('booking','airbnb');
 v_receipt:=jsonb_build_object('batchId',p_batch,'manifestSha256',v_hash,'occupiedBefore',v_before::text,'occupiedAfter',v_after::text,
  'newlyOpened','{}','newlyClosed','{}','archivedReservations',22,'archivedBlocks',jsonb_array_length(p_manifest->'blocks'),'businessRowsUnchanged',true,'downloads',0);
 update public.calendar_simple_control set receipt=v_receipt where id;
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values('booking',p_batch,'simple_calendar_activated','{}',v_receipt,p_admin);
 return v_receipt;
end $$;

create function public.rollback_calendar_simple(p_batch uuid,p_admin uuid,p_authorization text) returns jsonb
language plpgsql set search_path='' as $$
declare c public.calendar_simple_control%rowtype;v_before datemultirange;v_after datemultirange;
begin
 if current_user<>'postgres' or p_authorization is distinct from 'AUTHORIZE_ICAL_SIMPLE_ROLLBACK'
  or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner') then raise exception 'EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('ical:booking'));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 select * into strict c from public.calendar_simple_control where id for update;
 if c.batch_id is distinct from p_batch then raise exception 'ICAL_SIMPLE_ROLLBACK_BATCH_MISMATCH';end if;
 if not c.active then return jsonb_build_object('alreadyInactive',true);end if;
 if exists(select 1 from public.calendar_technical_archive a join public.reservations r on a.kind='reservation' and a.object_id=r.id where a.before_state is distinct from to_jsonb(r))
 or exists(select 1 from public.calendar_technical_archive a join public.calendar_blocks b on a.kind='block' and a.object_id=b.id where a.before_state is distinct from to_jsonb(b))
 then raise exception 'ICAL_SIMPLE_ARCHIVE_CHANGED';end if;
 v_before:=public.calendar_occupied_union(current_date,'9999-12-31');
 update public.calendar_simple_control set active=false where id;
 v_after:=public.calendar_occupied_union(current_date,'9999-12-31');
 if v_before-v_after<>'{}'::datemultirange then raise exception 'ICAL_SIMPLE_ROLLBACK_WOULD_RELEASE_NEW_OCCUPATION';end if;
 update public.calendar_sources set status='error',suspicious_snapshot=true,reconciliation_blocked=true,
  last_error='ICAL_MODE_ROLLED_BACK_REVIEW_REQUIRED',updated_at=clock_timestamp()
 where provider in('booking','airbnb');
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values('booking',p_batch,'simple_calendar_rolled_back','{}',jsonb_build_object('preservedBusinessData',true),p_admin);
 return jsonb_build_object('active',false,'preservedBusinessData',true);
end $$;

-- Exceptional source-wide TECHNICAL change only. Missing real events are never released here.
create function public.review_calendar_simple_technical(p_provider text,p_candidate_sha256 text,p_admin uuid,p_evidence text,p_authorization text)
returns jsonb language plpgsql set search_path='' set timezone='UTC' as $$
declare s public.calendar_simple_state%rowtype;v_new datemultirange;v_before datemultirange;v_receipt jsonb;
begin
 if current_user<>'postgres' or p_authorization is distinct from 'AUTHORIZE_ICAL_TECHNICAL_REVIEW'
  or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
  or length(btrim(p_evidence))<40 or p_evidence is null then raise exception 'EXPLICIT_OPERATOR_AUTHORIZATION_REQUIRED';end if;
 perform pg_advisory_xact_lock(hashtext('ical:'||p_provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 select * into strict s from public.calendar_simple_state where provider=p_provider for update;
 if not public.calendar_simple_enabled() or s.candidate is null
  or s.candidate_reason not in('technical_variation_review','independent_snapshot_pending')
  or encode(sha256(convert_to(s.candidate::text,'UTF8')),'hex') is distinct from p_candidate_sha256
  or s.source_sha256 is distinct from(select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex')from public.calendar_sources where provider=p_provider and enabled)
 then raise exception 'ICAL_TECHNICAL_CANDIDATE_CHANGED_OR_NOT_REVIEWABLE';end if;
 select coalesce(range_agg(daterange(greatest((e->>'start')::date,current_date),(e->>'end')::date,'[)')),'{}')into v_new
 from jsonb_array_elements(s.candidate)e where e->>'kind'='block' and not(e->>'cancelled')::boolean and (e->>'end')::date>current_date;
 v_before:=s.technical_ranges;
 update public.calendar_simple_state set technical_ranges=v_new,candidate=null,candidate_reason=null where provider=p_provider;
 -- A decision is not a download and must not fabricate a healthy-sync date.
 update public.calendar_sources set suspicious_snapshot=false,reconciliation_blocked=false,protected_count=0,missing_count=0,
  missing_percentage=0,last_error=null,updated_at=clock_timestamp()where provider=p_provider;
 v_receipt:=jsonb_build_object('candidateSha256',p_candidate_sha256,'technicalBefore',v_before::text,'technicalAfter',v_new::text,'proof',p_evidence,'businessRowsChanged',0,'downloads',0);
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values(p_provider,(select batch_id from public.calendar_simple_control where id),'simple_technical_review',jsonb_build_object('technicalRanges',v_before::text),v_receipt,p_admin);
 return v_receipt;
end $$;
revoke all on function public.calendar_occupied_union(date,date),public.activate_calendar_simple(uuid,jsonb,uuid,text),public.rollback_calendar_simple(uuid,uuid,text)from public,anon,authenticated,service_role;
revoke all on function public.review_calendar_simple_technical(text,text,uuid,text,text)from public,anon,authenticated,service_role;

$simple_ddl$]);
do $ledger$ begin if current_setting('app.simple_ledger_before')::jsonb is distinct from(select coalesce(jsonb_agg(to_jsonb(m)order by version),'[]')from supabase_migrations.schema_migrations m where version<>'202612290054')then raise exception 'SIMPLE_HISTORICAL_LEDGER_CHANGED';end if;end $ledger$;
commit;
