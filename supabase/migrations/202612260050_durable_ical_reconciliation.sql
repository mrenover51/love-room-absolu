-- Additive reconciliation v2. No data backfill, deletion, or automatic legacy
-- reservation cancellation. Deploy before the new application; the existing
-- sync_external_calendar(text,jsonb,timestamptz) contract is preserved.
begin;
alter table public.calendar_sources
  add column reconciliation_baseline_fingerprint text,
  add column reconciliation_baseline_at timestamptz,
  add column reconciliation_baseline_by uuid references auth.users(id);
alter table public.reservations add column ical_identity_kind text not null default 'legacy_unknown'
  check(ical_identity_kind in('legacy_unknown','reservation','retired_technical'));
alter table public.calendar_blocks add column reconciliation_state text not null default 'unverified'
  check(reconciliation_state in('unverified','current','quarantined','superseded','cancelled_explicit'));
alter table public.calendar_missing_observations
  add column observation_day date,
  add column source_fingerprint text,
  add column resolved_at timestamptz,
  add column resolution text;
create table public.calendar_snapshot_observations(
  id uuid primary key default gen_random_uuid(), provider text not null check(provider in('booking','airbnb')),
  observed_at timestamptz not null, last_seen_at timestamptz not null, observation_day date not null, source_fingerprint text not null,
  payload_fingerprint text not null, events jsonb not null,
  unique(provider,observation_day,source_fingerprint,payload_fingerprint)
);
create table public.calendar_reconciliation_actions(
  id uuid primary key default gen_random_uuid(), provider text not null check(provider in('booking','airbnb')),
  ical_uid text,object_id uuid,action text not null,before_state jsonb not null,evidence jsonb not null,
  admin_id uuid references auth.users(id),created_at timestamptz not null default now()
);
create index calendar_snapshot_observations_latest_idx on public.calendar_snapshot_observations(provider,last_seen_at desc);
create index calendar_reconciliation_actions_object_idx on public.calendar_reconciliation_actions(object_id,action,created_at desc);
create index calendar_blocks_active_provider_dates_idx on public.calendar_blocks(provider,end_date)
  where status in('confirmed','blocked');
create index reservations_external_active_dates_idx on public.reservations(provider,check_out)
  where ical_uid is not null and status<>'cancelled';
alter table public.calendar_snapshot_observations enable row level security;
alter table public.calendar_reconciliation_actions enable row level security;
create policy "admins read calendar snapshots" on public.calendar_snapshot_observations for select to authenticated using(public.is_admin());
create policy "admins read reconciliation actions" on public.calendar_reconciliation_actions for select to authenticated using(public.is_admin());
revoke all on public.calendar_snapshot_observations,public.calendar_reconciliation_actions from public,anon,authenticated,service_role;
grant select on public.calendar_snapshot_observations,public.calendar_reconciliation_actions to authenticated,service_role;

-- A verified retained customer stays unavailable. Human evidence can resolve
-- the source quarantine without cancelling the reservation or inferring that
-- absence outside a provider's rolling horizon means cancellation.
create function public.calendar_customer_absence_acknowledged(p_id uuid,p_start date,p_end date)
returns boolean language sql stable set search_path='' as $$
 select exists(select 1 from public.calendar_reconciliation_actions a
   where a.object_id=p_id and a.action='retain_missing_customer'
     and a.created_at>=now()-interval '7 days'
     and a.evidence->>'start'=p_start::text and a.evidence->>'end'=p_end::text
     and not exists(select 1 from public.calendar_reconciliation_actions revoked
       where revoked.object_id=p_id and revoked.action='revoke_customer_retention'
         and revoked.created_at>=a.created_at))
   and not exists(select 1 from public.calendar_blocks b join public.reservations r
     on b.provider=r.provider and b.ical_uid=r.ical_uid where r.id=p_id
     and b.status in('confirmed','blocked') and (b.start_date<p_start or b.end_date>p_end))
$$;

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
      and r.source::text<>p_provider) then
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
  v_suspicious := v_protected>0 or v_active_events=0 or exists(
    select 1 from public.calendar_conflicts where provider=p_provider
      and status='open' and conflict_kind='reservation_conflict');
  v_decision := case when v_customer_missing>0 then 'manual_customer_review_required'
    when v_active_events=0 then 'no_active_events_protected'
    when v_protected>0 and not v_baseline then 'baseline_approval_required'
    when v_protected>0 then 'independent_observations_pending'
    when v_suspicious then 'reservation_conflict_review_required'
    when v_superseded>0 then 'technical_reconciled' else 'no_changes' end;

  update public.calendar_sources
  set status = case when v_active_events=0 then 'error' else 'ok' end, last_sync = p_synced_at,
      last_successful_sync = case when v_suspicious then last_successful_sync else p_synced_at end,
      last_error = case when v_suspicious then 'ICAL_SUSPICIOUS_SNAPSHOT_PROTECTED' else null end,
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

-- Explicit owner/admin classification, not a bulk cleanup or customer-cancel API.
create function public.review_legacy_technical_reservation(
 p_id uuid,p_admin_id uuid,p_expected_start date,p_expected_end date,p_note text,p_evidence_ref text
) returns void language plpgsql security definer set search_path='' as $$
declare r public.reservations%rowtype;
begin
 perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if not exists(select 1 from public.admin_profiles where user_id=p_admin_id and role in('admin','owner'))
   or length(btrim(coalesce(p_note,'')))<40 or length(btrim(coalesce(p_evidence_ref,'')))<8 then
   raise exception 'CALENDAR_REVIEW_EVIDENCE_REQUIRED'; end if;
 select * into r from public.reservations where id=p_id for update;
 if not found or r.provider not in('booking','airbnb') or r.source::text<>r.provider or r.ical_uid is null
   or r.check_in is distinct from p_expected_start or r.check_out is distinct from p_expected_end then
   raise exception 'CALENDAR_REVIEW_PRECONDITION_FAILED'; end if;
 if r.ical_identity_kind='retired_technical' and r.status='cancelled' then return; end if;
 if r.ical_identity_kind<>'legacy_unknown' or r.status<>'confirmed'
   or not exists(select 1 from public.calendar_blocks b where b.provider=r.provider and b.ical_uid=r.ical_uid and b.object_kind='technical_block') then
   raise exception 'CALENDAR_REVIEW_NOT_PROVEN_TECHNICAL'; end if;
 insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence,admin_id)
 values(r.provider,r.ical_uid,r.id,'reviewed_legacy_technical',
   jsonb_build_object('status',r.status,'sync_status',r.sync_status,'ical_identity_kind',r.ical_identity_kind,'updated_at',r.updated_at),
   jsonb_build_object('note',left(p_note,1000),'evidenceRef',left(p_evidence_ref,300),'start',p_expected_start,'end',p_expected_end),p_admin_id);
 update public.reservations set status='cancelled',sync_status='cancelled',ical_identity_kind='retired_technical',updated_at=now() where id=p_id;
end $$;

create function public.approve_calendar_reconciliation_baseline(p_provider text,p_admin_id uuid,p_snapshot_id uuid,p_note text)
returns void language plpgsql security definer set search_path='' as $$
declare s public.calendar_snapshot_observations%rowtype; v_fingerprint text;
begin
 if p_provider not in('booking','airbnb') or p_provider is null then raise exception 'ICAL_PROVIDER_INVALID'; end if;
 perform pg_advisory_xact_lock(hashtext('ical:'||p_provider));
 perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if not exists(select 1 from public.admin_profiles where user_id=p_admin_id and role in('admin','owner'))
   or length(btrim(coalesce(p_note,'')))<40 then raise exception 'CALENDAR_REVIEW_EVIDENCE_REQUIRED'; end if;
 select * into s from public.calendar_snapshot_observations where id=p_snapshot_id and provider=p_provider;
 select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex') into v_fingerprint
   from public.calendar_sources where provider=p_provider and enabled and nullif(btrim(import_url),'') is not null and status='ok';
 if s.id is null or s.source_fingerprint is distinct from v_fingerprint or v_fingerprint is null
   or s.last_seen_at<now()-interval '15 minutes'
   or exists(select 1 from public.calendar_snapshot_observations where provider=p_provider and last_seen_at>s.last_seen_at)
   or not exists(select 1 from jsonb_array_elements(s.events) e where not coalesce((e->>'cancelled')::boolean,false) and (e->>'end')::date>(now() at time zone 'UTC')::date)
   or exists(select 1 from public.reservations r where r.provider=p_provider and r.status<>'cancelled'
     and r.check_out>(now() at time zone 'UTC')::date and r.ical_uid is not null
     and not public.calendar_customer_absence_acknowledged(r.id,r.check_in,r.check_out)
     and (not exists(select 1 from jsonb_array_elements(s.events) e where e->>'uid'=r.ical_uid)
       or (r.ical_identity_kind='legacy_unknown' and exists(select 1 from public.calendar_blocks b
         where b.provider=r.provider and b.ical_uid=r.ical_uid and b.object_kind='technical_block'))))
   or exists(select 1 from public.calendar_conflicts where provider=p_provider
     and status='open' and conflict_kind='reservation_conflict') then
   raise exception 'CALENDAR_BASELINE_UNRESOLVED'; end if;
 insert into public.calendar_reconciliation_actions(provider,action,before_state,evidence,admin_id)
   select p_provider,'approve_baseline',jsonb_build_object('fingerprint',reconciliation_baseline_fingerprint,'approvedAt',reconciliation_baseline_at,'adminId',reconciliation_baseline_by),
     jsonb_build_object('snapshotId',s.id,'note',left(p_note,1000)),p_admin_id from public.calendar_sources where provider=p_provider;
 update public.calendar_sources set reconciliation_baseline_fingerprint=v_fingerprint,
   reconciliation_baseline_at=now(),reconciliation_baseline_by=p_admin_id where provider=p_provider;
end $$;

create function public.acknowledge_retained_calendar_customer(
 p_id uuid,p_admin_id uuid,p_expected_start date,p_expected_end date,p_note text,p_evidence_ref text
) returns void language plpgsql security definer set search_path='' as $$
declare r public.reservations%rowtype;
begin
 perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if not exists(select 1 from public.admin_profiles where user_id=p_admin_id and role in('admin','owner'))
   or length(btrim(coalesce(p_note,'')))<40 or length(btrim(coalesce(p_evidence_ref,'')))<8 then
   raise exception 'CALENDAR_REVIEW_EVIDENCE_REQUIRED'; end if;
 select * into r from public.reservations where id=p_id for update;
 if not found or r.provider not in('booking','airbnb') or r.source::text<>r.provider or r.status<>'confirmed' or r.ical_uid is null
   or r.check_in is distinct from p_expected_start or r.check_out is distinct from p_expected_end then
   raise exception 'CALENDAR_REVIEW_PRECONDITION_FAILED'; end if;
 if public.calendar_customer_absence_acknowledged(r.id,r.check_in,r.check_out) then return; end if;
 insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence,admin_id)
   values(r.provider,r.ical_uid,r.id,'retain_missing_customer',
     jsonb_build_object('status',r.status,'ical_identity_kind',r.ical_identity_kind,'updated_at',r.updated_at),
     jsonb_build_object('start',r.check_in,'end',r.check_out,'note',left(p_note,1000),'evidenceRef',left(p_evidence_ref,300)),p_admin_id);
 update public.reservations set ical_identity_kind='reservation',updated_at=now() where id=r.id;
end $$;
revoke all on function public.sync_external_calendar(text,jsonb,timestamptz),
 public.calendar_customer_absence_acknowledged(uuid,date,date),
 public.acknowledge_retained_calendar_customer(uuid,uuid,date,date,text,text),
 public.review_legacy_technical_reservation(uuid,uuid,date,date,text,text),
 public.approve_calendar_reconciliation_baseline(text,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.sync_external_calendar(text,jsonb,timestamptz),
 public.calendar_customer_absence_acknowledged(uuid,date,date),
 public.acknowledge_retained_calendar_customer(uuid,uuid,date,date,text,text),
 public.review_legacy_technical_reservation(uuid,uuid,date,date,text,text),
 public.approve_calendar_reconciliation_baseline(text,uuid,uuid,text) to service_role;
commit;
