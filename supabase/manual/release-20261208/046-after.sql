-- READ ONLY. Run separately at the documented step.
select 'sync_external_calendar(text,jsonb,timestamp with time zone)' as function_name,
  has_function_privilege('anon','public.sync_external_calendar(text,jsonb,timestamp with time zone)','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.sync_external_calendar(text,jsonb,timestamp with time zone)','execute') as authenticated_must_be_false,
  has_function_privilege('service_role','public.sync_external_calendar(text,jsonb,timestamp with time zone)','execute') as service_must_be_true;



select position('15 minutes' in pg_get_functiondef('public.sync_external_calendar(text,jsonb,timestamptz)'::regprocedure))>0 as must_be_true;
select position('absolu_reservations' in pg_get_functiondef('public.sync_external_calendar(text,jsonb,timestamptz)'::regprocedure))>0 as must_be_true;
