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
