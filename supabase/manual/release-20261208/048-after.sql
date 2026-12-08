-- READ ONLY. Run separately at the documented step.
select 'guest_communication_candidates(timestamp with time zone,uuid,integer)' as function_name,
  has_function_privilege('anon','public.guest_communication_candidates(timestamp with time zone,uuid,integer)','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.guest_communication_candidates(timestamp with time zone,uuid,integer)','execute') as authenticated_must_be_false,
  has_function_privilege('service_role','public.guest_communication_candidates(timestamp with time zone,uuid,integer)','execute') as service_must_be_true;
select count(*)=1 as must_be_true from information_schema.columns where table_schema='public' and table_name='reservation_communications' and column_name in ('next_attempt_at');
select count(*)=1 as must_be_true from information_schema.columns where table_schema='public' and table_name='notifications' and column_name in ('dedupe_key');
select count(*)=1 as must_be_true from information_schema.columns where table_schema='public' and table_name='seo_audits' and column_name in ('report_hash');
select i.indisvalid and i.indisready as must_be_true from pg_index i where i.indexrelid='public.notifications_dedupe_key_key'::regclass;
select i.indisvalid and i.indisready as must_be_true from pg_index i where i.indexrelid='public.seo_audits_report_hash_key'::regclass;
select i.indisvalid and i.indisready as must_be_true from pg_index i where i.indexrelid='public.communications_pending_confirmation'::regclass;
select i.indisvalid and i.indisready as must_be_true from pg_index i where i.indexrelid='public.reservations_confirmed_arrival'::regclass;
select i.indisvalid and i.indisready as must_be_true from pg_index i where i.indexrelid='public.reservations_confirmed_departure'::regclass;



select count(*)<=100 as must_be_true from public.guest_communication_candidates(now(),null,100);
select count(*) as processing_to_investigate from public.reservation_communications where status='processing' and updated_at<now()-interval '30 minutes';
