-- READ ONLY. Run separately at the documented step.
select 'reservations' as table_name,to_regclass('public.reservations') is not null as must_be_true;
select 'reservation_requests' as table_name,to_regclass('public.reservation_requests') is not null as must_be_true;
select 'reservation_communications' as table_name,to_regclass('public.reservation_communications') is not null as must_be_true;
select 'blocked_dates' as table_name,to_regclass('public.blocked_dates') is not null as must_be_true;
select 'calendar_blocks' as table_name,to_regclass('public.calendar_blocks') is not null as must_be_true;
-- Preserve these definitions/ACLs with the release evidence for a controlled rollback.
select p.oid::regprocedure as signature,pg_get_functiondef(p.oid) as definition,p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('confirm_reservation','require_reservation_approval','release_inactive_direct_booking_block');

select to_regprocedure('public.create_approved_checkout_reservation(uuid,jsonb)') is not null as must_be_true;
select count(*)=1 as must_be_true from information_schema.columns where table_schema='public' and table_name='reservation_communications' and column_name='next_attempt_at';
