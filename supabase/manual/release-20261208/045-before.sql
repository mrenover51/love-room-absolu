-- READ ONLY. Run separately at the documented step.
select 'reservation_requests' as table_name,to_regclass('public.reservation_requests') is not null as must_be_true;
select 'reservations' as table_name,to_regclass('public.reservations') is not null as must_be_true;
select 'admin_profiles' as table_name,to_regclass('public.admin_profiles') is not null as must_be_true;
select 'audit_logs' as table_name,to_regclass('public.audit_logs') is not null as must_be_true;
select 'calendar_sources' as table_name,to_regclass('public.calendar_sources') is not null as must_be_true;
select 'calendar_blocks' as table_name,to_regclass('public.calendar_blocks') is not null as must_be_true;
select 'blocked_dates' as table_name,to_regclass('public.blocked_dates') is not null as must_be_true;
-- Preserve these definitions/ACLs with the release evidence for a controlled rollback.
select p.oid::regprocedure as signature,pg_get_functiondef(p.oid) as definition,p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('record_reservation_verification','create_approved_checkout_reservation','public_availability_snapshot','require_reservation_approval','release_inactive_direct_booking_block');
-- Before first application: zero rows; otherwise STOP and compare schema/version.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name='reservation_requests' and column_name in ('verified_at','verified_by','verification_method','verification_note');
-- Before first application: zero rows; otherwise STOP and compare schema/version.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name='reservations' and column_name in ('approval_request_id');
