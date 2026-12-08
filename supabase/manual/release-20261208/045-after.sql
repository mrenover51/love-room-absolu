-- READ ONLY. Run separately at the documented step.
select 'record_reservation_verification(uuid,uuid,text,text)' as function_name,
  has_function_privilege('anon','public.record_reservation_verification(uuid,uuid,text,text)','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.record_reservation_verification(uuid,uuid,text,text)','execute') as authenticated_must_be_false,
  has_function_privilege('service_role','public.record_reservation_verification(uuid,uuid,text,text)','execute') as service_must_be_true;
select 'create_approved_checkout_reservation(uuid,jsonb)' as function_name,
  has_function_privilege('anon','public.create_approved_checkout_reservation(uuid,jsonb)','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.create_approved_checkout_reservation(uuid,jsonb)','execute') as authenticated_must_be_false,
  has_function_privilege('service_role','public.create_approved_checkout_reservation(uuid,jsonb)','execute') as service_must_be_true;
select 'public_availability_snapshot(date,date)' as function_name,
  has_function_privilege('anon','public.public_availability_snapshot(date,date)','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.public_availability_snapshot(date,date)','execute') as authenticated_must_be_false,
  has_function_privilege('service_role','public.public_availability_snapshot(date,date)','execute') as service_must_be_true;
select count(*)=4 as must_be_true from information_schema.columns where table_schema='public' and table_name='reservation_requests' and column_name in ('verified_at','verified_by','verification_method','verification_note');
select count(*)=1 as must_be_true from information_schema.columns where table_schema='public' and table_name='reservations' and column_name in ('approval_request_id');

select count(*)=2 as must_be_true from pg_trigger where tgrelid='public.reservations'::regclass and not tgisinternal and tgenabled='O' and tgname in ('require_reservation_approval_insert','require_reservation_approval_confirmation');
select jsonb_typeof(public.public_availability_snapshot(current_date,current_date+31)->'ranges')='array' as must_be_true;
-- No historical approval evidence should have been invented.
select count(*) as evidence_rows_expected_zero_during_frozen_cutover from public.reservation_requests where verified_at is not null;
