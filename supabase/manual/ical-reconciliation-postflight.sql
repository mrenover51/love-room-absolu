-- READ ONLY. Run on the isolated rehearsal database first.
begin read only;
select proname,prosecdef,proconfig,
 has_function_privilege('anon',p.oid,'execute') as anon_must_be_false,
 has_function_privilege('authenticated',p.oid,'execute') as authenticated_must_be_false,
 has_function_privilege('service_role',p.oid,'execute') as service_role_must_be_true
from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
and proname in('sync_external_calendar','review_legacy_technical_reservation','acknowledge_retained_calendar_customer','approve_calendar_reconciliation_baseline');
select has_table_privilege('authenticated','public.calendar_reconciliation_actions','insert') as client_audit_insert_must_be_false,
 has_table_privilege('authenticated','public.calendar_snapshot_observations','delete') as client_snapshot_delete_must_be_false;
select provider,status,suspicious_snapshot,reconciliation_blocked,last_successful_sync
from public.calendar_sources where provider in('booking','airbnb');
commit;
