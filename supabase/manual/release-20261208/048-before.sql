-- READ ONLY. Run separately at the documented step.
select 'reservation_communications' as table_name,to_regclass('public.reservation_communications') is not null as must_be_true;
select 'notifications' as table_name,to_regclass('public.notifications') is not null as must_be_true;
select 'seo_audits' as table_name,to_regclass('public.seo_audits') is not null as must_be_true;
select 'reservations' as table_name,to_regclass('public.reservations') is not null as must_be_true;
-- Preserve these definitions/ACLs with the release evidence for a controlled rollback.
select p.oid::regprocedure as signature,pg_get_functiondef(p.oid) as definition,p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('guest_communication_candidates','require_reservation_approval','release_inactive_direct_booking_block');
-- Before first application: zero rows; otherwise STOP and compare schema/version.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name='reservation_communications' and column_name in ('next_attempt_at');
-- Before first application: zero rows; otherwise STOP and compare schema/version.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name='notifications' and column_name in ('dedupe_key');
-- Before first application: zero rows; otherwise STOP and compare schema/version.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name='seo_audits' and column_name in ('report_hash');
