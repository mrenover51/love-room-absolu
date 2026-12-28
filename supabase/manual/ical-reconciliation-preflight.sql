-- READ ONLY. Operator-run only after production access is authorized.
begin read only;
select now() as captured_at, provider,enabled,status,last_sync,last_successful_sync,
 suspicious_snapshot,reconciliation_blocked,protected_count,missing_count
from public.calendar_sources where provider in('booking','airbnb');
select provider,count(*) as observations,
 count(*) filter(where suspicious) as suspicious,
 min(consecutive_count) as minimum_counter,max(consecutive_count) as maximum_counter
from public.calendar_missing_observations group by provider;
select provider,status,count(*) from public.reservations
where provider in('booking','airbnb') group by provider,status;
select provider,object_kind,status,count(*) from public.calendar_blocks
group by provider,object_kind,status;
select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,
 p.prosecdef,p.proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in('sync_external_calendar',
 'public_availability_snapshot','create_approved_checkout_reservation','confirm_reservation');
commit;
