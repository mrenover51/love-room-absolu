-- READ ONLY. Run separately at the documented step.
select 'confirm_reservation(uuid,text,text)' as function_name,
  has_function_privilege('anon','public.confirm_reservation(uuid,text,text)','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.confirm_reservation(uuid,text,text)','execute') as authenticated_must_be_false,
  has_function_privilege('service_role','public.confirm_reservation(uuid,text,text)','execute') as service_must_be_true;






select position('STRIPE_SESSION_MISMATCH' in pg_get_functiondef('public.confirm_reservation(uuid,text,text)'::regprocedure))>0 as must_be_true;
select count(*)=1 as must_be_true from pg_trigger where tgrelid='public.reservations'::regclass and not tgisinternal and tgenabled='O' and tgname='release_inactive_direct_booking_block';
select has_function_privilege('anon','public.release_inactive_direct_booking_block()','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.release_inactive_direct_booking_block()','execute') as authenticated_must_be_false;
select position('insert into public.reservation_communications' in pg_get_functiondef('public.confirm_reservation(uuid,text,text)'::regprocedure))>0 as must_be_true;
select count(*) as confirmed_direct_without_queued_confirmation_to_investigate from public.reservations r where source='direct' and status='confirmed' and check_out>=current_date and not exists(select 1 from public.reservation_communications c where c.reservation_id=r.id and c.type='confirmation');
