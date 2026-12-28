-- Operator-session helpers only. Load inside an explicitly authorized transaction.
-- No permanent function, migration, email call or financial-field update.
create function pg_temp.airbnb_block_hash(b public.calendar_blocks) returns text
language sql stable set search_path='' set timezone='UTC' set datestyle='ISO,YMD'
as $$select encode(sha256(convert_to(to_jsonb(b)::text,'UTF8')),'hex')$$;

create function pg_temp.review_airbnb_pair(p_id uuid,p_reservation uuid,p_block uuid,p_admin uuid,
 p_kind text,p_rhash text,p_bhash text,p_source_sha256 text,p_note text,p_proof text) returns uuid
language plpgsql set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare r public.reservations%rowtype;b public.calendar_blocks%rowtype;v_source text;v_before jsonb;
begin
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if p_id is null or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
  or p_kind is null or p_kind not in('voluntary_closure','proven_inactive')
  or length(btrim(coalesce(p_note,'')))<40 or length(btrim(coalesce(p_proof,'')))<8 then raise exception 'AIRBNB_OWNER_EVIDENCE_REQUIRED';end if;
 if exists(select 1 from public.calendar_reconciliation_actions where id=p_id) then raise exception 'AIRBNB_REVIEW_ID_ALREADY_USED';end if;
 select * into strict r from public.reservations where id=p_reservation for update;
 select * into strict b from public.calendar_blocks where id=p_block for update;
 if r.provider<>'airbnb' or r.source::text<>'airbnb' or r.status<>'confirmed' or r.ical_uid is null
  or b.provider<>'airbnb' or b.ical_uid is distinct from r.ical_uid or b.start_date<>r.check_in or b.end_date<>r.check_out
  or b.status<>'confirmed' or b.object_kind<>'reservation' or r.ical_identity_kind<>'legacy_unknown'
  or public.calendar_scope_state_hash(r) is distinct from p_rhash or pg_temp.airbnb_block_hash(b) is distinct from p_bhash
  or r.subtotal<>0 or r.extras_total<>0 or r.taxes<>0 or r.total<>0 or r.approval_request_id is not null
  or r.stripe_checkout_session is not null or r.stripe_payment_intent is not null
  or r.stripe_checkout_session_id is not null or r.stripe_payment_intent_id is not null
  or exists(select 1 from public.reservation_requests where reservation_id=r.id)
  or exists(select 1 from public.reservation_options where reservation_id=r.id)
  or exists(select 1 from public.reservation_communications where reservation_id=r.id)
  or exists(select 1 from public.email_logs where reservation_id=r.id)
  or exists(select 1 from public.blocked_dates where source='direct' and external_uid=r.id::text)
 then raise exception 'AIRBNB_PAIR_CHANGED_OR_BUSINESS_LINKED';end if;
 select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex') into v_source from public.calendar_sources where provider='airbnb' and enabled and nullif(btrim(import_url),'') is not null;
 if v_source is null or v_source is distinct from p_source_sha256 then raise exception 'AIRBNB_SOURCE_CHANGED';end if;
 if p_kind='voluntary_closure' and not exists(select 1 from public.blocked_dates where source='manual' and start_date<=r.check_in and end_date>=r.check_out)
 then raise exception 'AIRBNB_DURABLE_CLOSURE_REQUIRED';end if;
 v_before:=jsonb_build_object('reservation',jsonb_build_object('id',r.id,'status',r.status,'sync_status',r.sync_status),
  'block',jsonb_build_object('id',b.id,'status',b.status,'reconciliation_state',b.reconciliation_state),
  'start',r.check_in,'end',r.check_out,'reservationSha256',p_rhash,'blockSha256',p_bhash);
 update public.reservations set status='cancelled',sync_status='cancelled',updated_at=clock_timestamp() where id=r.id;
 update public.calendar_blocks set status='cancelled',reconciliation_state='cancelled_explicit' where id=b.id;
 insert into public.calendar_reconciliation_actions(id,provider,ical_uid,object_id,action,before_state,evidence,admin_id)
 select p_id,'airbnb',r.ical_uid,r.id,'owner_airbnb_pair_review',v_before,
  jsonb_build_object('kind',p_kind,'proof',left(p_proof,300),'note',left(p_note,1000),'sourceSha256',v_source,
   'afterReservationSha256',public.calendar_scope_state_hash(rr),'afterBlockSha256',pg_temp.airbnb_block_hash(bb)),p_admin
 from public.reservations rr,public.calendar_blocks bb where rr.id=r.id and bb.id=b.id;
 return p_id;
end $$;

create function pg_temp.reverse_airbnb_pair(p_review uuid,p_admin uuid,p_note text) returns void
language plpgsql set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare a public.calendar_reconciliation_actions%rowtype;r public.reservations%rowtype;b public.calendar_blocks%rowtype;v_source text;
begin
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner') or length(btrim(coalesce(p_note,'')))<40 then raise exception 'AIRBNB_OWNER_EVIDENCE_REQUIRED';end if;
 select * into strict a from public.calendar_reconciliation_actions where id=p_review and provider='airbnb' and action='owner_airbnb_pair_review';
 if exists(select 1 from public.calendar_reconciliation_actions where action='reverse_owner_airbnb_review' and evidence->>'reviewId'=p_review::text) then raise exception 'AIRBNB_REVIEW_ALREADY_REVERSED';end if;
 select * into strict r from public.reservations where id=a.object_id for update;
 select * into strict b from public.calendar_blocks where id=(a.before_state->'block'->>'id')::uuid for update;
 select encode(sha256(convert_to(btrim(import_url),'UTF8')),'hex') into v_source from public.calendar_sources where provider='airbnb' and enabled;
 if public.calendar_scope_state_hash(r) is distinct from a.evidence->>'afterReservationSha256'
  or pg_temp.airbnb_block_hash(b) is distinct from a.evidence->>'afterBlockSha256'
  or v_source is distinct from a.evidence->>'sourceSha256'
  or exists(select 1 from public.reservation_requests where reservation_id=r.id)
  or exists(select 1 from public.reservation_options where reservation_id=r.id)
  or exists(select 1 from public.reservation_communications where reservation_id=r.id)
  or exists(select 1 from public.email_logs where reservation_id=r.id)
 then raise exception 'AIRBNB_INVERSE_STATE_CHANGED';end if;
 if exists(select 1 from public.calendar_effective_reservations other where other.id<>r.id
  and (other.created_at>=a.created_at or other.updated_at>=a.created_at)
  and other.effective_check_in<r.check_out and other.effective_check_out>r.check_in
  and (other.status='confirmed' or other.status='pending_payment' and other.payment_expires_at>now()))
  or exists(select 1 from public.calendar_blocks other where other.id<>b.id and other.status in('confirmed','blocked')
   and other.start_date<r.check_out and other.end_date>r.check_in and (other.created_at>=a.created_at or other.last_sync>=a.created_at))
  or exists(select 1 from public.reservation_requests other where other.statut='pending_payment' and other.expires_at>now()
   and other.date_arrivee<r.check_out and other.date_depart>r.check_in and (other.created_at>=a.created_at or other.updated_at>=a.created_at))
 then raise exception 'AIRBNB_INVERSE_NEW_OCCUPATION';end if;
 update public.reservations set status=(a.before_state->'reservation'->>'status')::public.reservation_status,
  sync_status=a.before_state->'reservation'->>'sync_status',updated_at=clock_timestamp() where id=r.id;
 update public.calendar_blocks set status=a.before_state->'block'->>'status',reconciliation_state=a.before_state->'block'->>'reconciliation_state' where id=b.id;
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
 values('airbnb',r.id,'reverse_owner_airbnb_review',jsonb_build_object('status',r.status,'blockStatus',b.status),jsonb_build_object('reviewId',p_review,'note',left(p_note,1000)),p_admin);
end $$;
revoke all on function pg_temp.review_airbnb_pair(uuid,uuid,uuid,uuid,text,text,text,text,text,text),pg_temp.reverse_airbnb_pair(uuid,uuid,text),pg_temp.airbnb_block_hash(public.calendar_blocks) from public,anon,authenticated,service_role;
