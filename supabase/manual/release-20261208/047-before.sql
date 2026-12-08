-- READ ONLY. Run separately at the documented step.
select 'marketing_events' as table_name,to_regclass('public.marketing_events') is not null as must_be_true;
-- Preserve these definitions/ACLs with the release evidence for a controlled rollback.
select p.oid::regprocedure as signature,pg_get_functiondef(p.oid) as definition,p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('require_reservation_approval','release_inactive_direct_booking_block');
-- Before first application: zero rows; otherwise STOP and compare schema/version.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name='marketing_events' and column_name in ('event_id');
