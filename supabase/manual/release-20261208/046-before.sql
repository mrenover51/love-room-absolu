-- READ ONLY. Run separately at the documented step.
select 'calendar_sources' as table_name,to_regclass('public.calendar_sources') is not null as must_be_true;
select 'calendar_blocks' as table_name,to_regclass('public.calendar_blocks') is not null as must_be_true;
select 'calendar_missing_observations' as table_name,to_regclass('public.calendar_missing_observations') is not null as must_be_true;
select 'calendar_conflicts' as table_name,to_regclass('public.calendar_conflicts') is not null as must_be_true;
select 'reservations' as table_name,to_regclass('public.reservations') is not null as must_be_true;
-- Preserve these definitions/ACLs with the release evidence for a controlled rollback.
select p.oid::regprocedure as signature,pg_get_functiondef(p.oid) as definition,p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('sync_external_calendar','require_reservation_approval','release_inactive_direct_booking_block');
