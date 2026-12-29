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
