-- Session-only operator helpers. No production execution without separate approval.
create function pg_temp.quarter_reservation_guard(r public.reservations) returns jsonb
language sql stable set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
 select jsonb_build_object('id',r.id,'provider',r.provider,'source',r.source,'uidSha256',encode(sha256(convert_to(r.ical_uid,'UTF8')),'hex'),
 'start',r.check_in,'end',r.check_out,'status',r.status,'syncStatus',r.sync_status,'paymentStatus',r.payment_status,
 'createdAt',r.created_at,'updatedAt',r.updated_at,'lastSync',r.last_sync,'currency',r.currency,'paymentExpiresAt',r.payment_expires_at,
 'subtotal',r.subtotal,'extras',r.extras_total,'taxes',r.taxes,'total',r.total,
 'approvalRequestId',r.approval_request_id)
$$;
create function pg_temp.quarter_block_guard(b public.calendar_blocks) returns jsonb
language sql stable set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
 select jsonb_build_object('id',b.id,'provider',b.provider,'uidSha256',encode(sha256(convert_to(b.ical_uid,'UTF8')),'hex'),
 'start',b.start_date,'end',b.end_date,'status',b.status,'kind',b.object_kind,'createdAt',b.created_at,
 'exactTechnicalTitle',b.summary='CLOSED - Not available')
$$;

create function pg_temp.finish_ical_quarter(p_release uuid,p_admin uuid,p_expected jsonb,p_evidence jsonb,p_note text)
returns jsonb language plpgsql set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare x jsonb;r public.reservations%rowtype;b public.calendar_blocks%rowtype;
 booking_id uuid;jan_id uuid;feb_id uuid;jan_block uuid;feb_block uuid;hold_id uuid;hold_ids uuid[]:='{}';
 jan_review uuid:=gen_random_uuid();feb_review uuid:=gen_random_uuid();s date;e date;tag text;proof text;
 j jsonb;v_free integer[];v_receipt jsonb;airbnb_source text;
begin
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('ical:booking'));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if p_release is null or not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner')
  or length(btrim(coalesce(p_note,'')))<40 then raise exception 'FINAL_OWNER_REQUIRED';end if;
 if coalesce(p_evidence->>'bookingNoOtherStayT1','')<>'true' or coalesce(p_evidence->>'bookingStayVerified','')<>'true'
  or coalesce(p_evidence->>'jan23Voluntary','')<>'true' or coalesce(p_evidence->>'feb13Inactive','')<>'true'
  or coalesce(p_evidence->>'currentExtranetsChecked','')<>'true'
  or p_evidence->>'bookingJan7Start' is distinct from '2027-01-07' or p_evidence->>'bookingJan7End' is distinct from '2027-01-08'
 then raise exception 'FINAL_COMMERCIAL_PROOFS_REQUIRED_OR_TARGET_NEEDS_REVISION';end if;
 if coalesce(p_evidence->>'airbnbJan23FinancialClear','')<>'true' or coalesce(p_evidence->>'airbnbFeb13FinancialClear','')<>'true'
 then raise exception 'FINAL_AIRBNB_FINANCIAL_REVIEW_REQUIRED';end if;
 -- A verified owner statement is sufficient to preserve the Booking night.
 -- An exact commercial reference is useful but never required to create a hold.
 foreach tag in array array['booking','bookingJan7','airbnbJan23','airbnbFeb13'] loop
  if length(btrim(coalesce(p_evidence->>tag,'')))<8 or (p_evidence->>tag)~*'^(TODO|REQUIRED|PLACEHOLDER)' then raise exception 'FINAL_PROOF_REFERENCE_REQUIRED_%',tag;end if;
 end loop;
 if jsonb_array_length(p_expected->'reservations')<>3 or jsonb_array_length(p_expected->'blocks')<>5 then raise exception 'FINAL_EXPECTED_SCOPE_CHANGED';end if;
 if (select count(distinct value->>'provider') from jsonb_array_elements(p_expected->'sources') where value->>'provider' in('booking','airbnb'))<>2 then raise exception 'FINAL_EXPECTED_SOURCES_REQUIRED';end if;
 for x in select value from jsonb_array_elements(p_expected->'sources') loop
  if not exists(select 1 from public.calendar_sources c where c.provider=x->>'provider' and c.enabled
   and encode(sha256(convert_to(btrim(c.import_url),'UTF8')),'hex')=x->>'urlSha256') then raise exception 'FINAL_SOURCE_CHANGED';end if;
  if x->>'provider'='airbnb' then airbnb_source:=x->>'urlSha256';end if;
 end loop;
 for x in select value from jsonb_array_elements(p_expected->'reservations') loop
  select * into strict r from public.reservations where id=(x->>'id')::uuid for update;
  -- Compare the immutable capture values BEFORE binding a new full-row decision
  -- receipt. New columns added by 050 are not pretended to exist in the capture.
  if not(x @> pg_temp.quarter_reservation_guard(r)) or r.ical_identity_kind<>'legacy_unknown'
   or r.subtotal<>0 or r.extras_total<>0 or r.taxes<>0 or r.total<>0 or r.approval_request_id is not null
   or r.stripe_checkout_session is not null or r.stripe_payment_intent is not null
   or r.stripe_checkout_session_id is not null or r.stripe_payment_intent_id is not null
   or exists(select 1 from public.reservation_requests where reservation_id=r.id)
   or exists(select 1 from public.reservation_options where reservation_id=r.id)
   or exists(select 1 from public.reservation_communications where reservation_id=r.id)
   or exists(select 1 from public.email_logs where reservation_id=r.id)
  then raise exception 'FINAL_RESERVATION_CHANGED_OR_LINKED_%',r.id;end if;
  if r.provider='booking' and r.check_in='2026-12-21' and r.check_out='2027-09-17' then booking_id:=r.id;
  elsif r.provider='airbnb' and r.check_in='2027-01-23' and r.check_out='2027-01-24' then jan_id:=r.id;
  elsif r.provider='airbnb' and r.check_in='2027-02-13' and r.check_out='2027-02-14' then feb_id:=r.id;
  else raise exception 'FINAL_UNEXPECTED_TARGET';end if;
 end loop;
 if booking_id is null or jan_id is null or feb_id is null then raise exception 'FINAL_TARGET_MISSING';end if;
 for x in select value from jsonb_array_elements(p_expected->'blocks') loop
  select * into strict b from public.calendar_blocks where id=(x->>'id')::uuid for update;
  -- Normal progress of lastSync alone is harmless; UID/dates/kind/status are exact.
  if not(x @> pg_temp.quarter_block_guard(b)) then raise exception 'FINAL_BLOCK_CHANGED_%',b.id;end if;
  if b.provider='airbnb' and b.ical_uid=(select ical_uid from public.reservations where id=jan_id) then jan_block:=b.id;end if;
  if b.provider='airbnb' and b.ical_uid=(select ical_uid from public.reservations where id=feb_id) then feb_block:=b.id;end if;
 end loop;
 if jan_block is null or feb_block is null then raise exception 'FINAL_COUNTERPART_MISSING';end if;
 if exists(select 1 from public.reservations a where a.check_in<'2027-04-01' and a.check_out>'2027-01-01'
   and (a.status='confirmed' or a.status='pending_payment' and a.payment_expires_at>now()) and a.id not in(booking_id,jan_id,feb_id))
  or exists(select 1 from public.reservation_requests where date_arrivee<'2027-04-01' and date_depart>'2027-01-01' and statut in('new','accepted','pending_payment'))
  or exists(select 1 from public.calendar_blocks a where a.start_date<'2027-04-01' and a.end_date>'2027-01-01' and a.status in('confirmed','blocked')
   and not exists(select 1 from jsonb_array_elements(p_expected->'blocks') as expected_block(value) where (expected_block.value->>'id')::uuid=a.id))
  or exists(select 1 from public.blocked_dates where start_date<'2027-04-01' and end_date>'2027-01-01')
 then raise exception 'FINAL_NEW_OCCUPATION_OR_REQUEST_REQUIRES_REVIEW';end if;

 -- Install every safety hold BEFORE any review of technical Booking effects.
 -- This is a manual occupation hold, never a new Booking/Airbnb reservation.
 for x in select * from jsonb_array_elements('[{"start":"2027-01-01","end":"2027-01-04","tag":"voluntary-start","proof":"booking"},{"start":"2027-01-23","end":"2027-01-24","tag":"voluntary-jan23","proof":"airbnbJan23"},{"start":"2027-01-07","end":"2027-01-08","tag":"real-booking-jan7","proof":"bookingJan7"}]'::jsonb) loop
  s:=(x->>'start')::date;e:=(x->>'end')::date;tag:=x->>'tag';proof:=p_evidence->>(x->>'proof');
  insert into public.blocked_dates(start_date,end_date,source,external_uid,reason)
   values(s,e,'manual','ical-final:'||p_release::text||':'||tag,case when tag='real-booking-jan7' then 'Occupation Booking vérifiée — protection de sécurité' else 'Fermeture volontaire confirmée' end)
   returning id into hold_id;
  hold_ids:=array_append(hold_ids,hold_id);
  insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
   values(case when tag in('voluntary-start','real-booking-jan7') then 'booking' else 'airbnb' end,hold_id,'owner_protected_nights','{}',
    jsonb_build_object('releaseId',p_release,'start',s,'end',e,'kind',tag,'proof',proof,'bookingReference',case when tag='real-booking-jan7' then nullif(btrim(p_evidence->>'bookingJan7Reference'),'') end),p_admin);
 end loop;
 select * into strict r from public.reservations where id=jan_id;select * into strict b from public.calendar_blocks where id=jan_block;
 perform pg_temp.review_airbnb_pair(jan_review,r.id,b.id,p_admin,'voluntary_closure',public.calendar_scope_state_hash(r),pg_temp.airbnb_block_hash(b),
  airbnb_source,p_note,p_evidence->>'airbnbJan23');
 select * into strict r from public.reservations where id=feb_id;select * into strict b from public.calendar_blocks where id=feb_block;
 perform pg_temp.review_airbnb_pair(feb_review,r.id,b.id,p_admin,'proven_inactive',public.calendar_scope_state_hash(r),pg_temp.airbnb_block_hash(b),
  airbnb_source,p_note,p_evidence->>'airbnbFeb13');
 select * into strict r from public.reservations where id=booking_id;
 perform public.review_calendar_scope(p_release,r.id,p_admin,'2027-01-01','2027-04-01',public.calendar_scope_state_hash(r),p_note,p_evidence->>'booking',
  '[{"start":"2027-01-01","end":"2027-01-04"},{"start":"2027-01-07","end":"2027-01-08"},{"start":"2027-01-23","end":"2027-01-24"}]');
 select public.public_availability_snapshot('2027-01-01','2027-04-01') into j;
 select array_agg(n order by m) into v_free from(select extract(month from d)::int m,count(*)::int n
  from generate_series('2027-01-01'::date,'2027-03-31'::date,interval '1 day') d
  where not exists(select 1 from jsonb_array_elements(j->'ranges') as occupied(value) where (occupied.value->>'start')::date<=d::date and (occupied.value->>'end')::date>d::date)
  group by 1) counts;
 if v_free is distinct from array[26,28,31] then raise exception 'FINAL_AVAILABILITY_DIFFERS_%',v_free;end if;
 v_receipt:=jsonb_build_object('releaseId',p_release,'bookingId',booking_id,'airbnbReviews',jsonb_build_array(jan_review,feb_review),
  'originalReservationIds',jsonb_build_array(booking_id,jan_id,feb_id),'protectedBlockIds',to_jsonb(hold_ids),'expected',p_expected,'availableNights',v_free);
 insert into public.calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id)
  values('booking',booking_id,'final_quarter_release','{}',v_receipt,p_admin);
 return v_receipt;
end $$;

create function pg_temp.undo_ical_quarter(p_release uuid,p_admin uuid,p_note text) returns jsonb
language plpgsql set search_path='' set timezone='UTC' set datestyle='ISO,YMD' as $$
declare receipt jsonb;x jsonb;d public.calendar_scoped_reviews%rowtype;
begin
 perform pg_advisory_xact_lock(hashtext('ical:airbnb'));perform pg_advisory_xact_lock(hashtext('ical:booking'));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if not exists(select 1 from public.admin_profiles where user_id=p_admin and role='owner') or length(btrim(coalesce(p_note,'')))<40 then raise exception 'FINAL_OWNER_REQUIRED';end if;
 select evidence into strict receipt from public.calendar_reconciliation_actions where action='final_quarter_release' and evidence->>'releaseId'=p_release::text;
 select * into strict d from public.calendar_scoped_reviews where id=p_release;
 if exists(select 1 from public.reservations a where a.check_in<d.ends_on and a.check_out>d.starts_on
  and (a.status='confirmed' or a.status='pending_payment' and a.payment_expires_at>now())
  and not exists(select 1 from jsonb_array_elements_text(receipt->'originalReservationIds') as original_id(value) where original_id.value::uuid=a.id))
  or exists(select 1 from public.reservation_requests where date_arrivee<d.ends_on and date_depart>d.starts_on and statut in('new','accepted','pending_payment'))
  or exists(select 1 from public.calendar_blocks a where a.start_date<d.ends_on and a.end_date>d.starts_on and a.status in('confirmed','blocked')
   and not exists(select 1 from jsonb_array_elements(receipt->'expected'->'blocks') as expected_block(value) where (expected_block.value->>'id')::uuid=a.id))
 then raise exception 'FINAL_UNDO_NEW_BUSINESS_DO_NOT_OVERWRITE';end if;
 if not exists(select 1 from public.reservations r where r.id=d.reservation_id and public.calendar_scope_state_hash(r)=d.expected_state_sha256)
 then raise exception 'FINAL_UNDO_BOOKING_STATE_CHANGED';end if;
 for x in select value from jsonb_array_elements(receipt->'airbnbReviews') loop
  perform pg_temp.reverse_airbnb_pair((x#>>'{}')::uuid,p_admin,p_note);
 end loop;
 perform public.revoke_calendar_scope(p_release,p_admin,p_note);
 return jsonb_build_object('releaseId',p_release,'reversed',true,'protectiveBlocksPreserved',receipt->'protectedBlockIds');
end $$;
revoke all on function pg_temp.finish_ical_quarter(uuid,uuid,jsonb,jsonb,text),pg_temp.undo_ical_quarter(uuid,uuid,text),
 pg_temp.quarter_reservation_guard(public.reservations),pg_temp.quarter_block_guard(public.calendar_blocks) from public,anon,authenticated,service_role;
