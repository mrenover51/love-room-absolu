-- READ ONLY. Run separately at the documented step.
select count(*)=1 as must_be_true from information_schema.columns where table_schema='public' and table_name='marketing_events' and column_name in ('event_id');
select i.indisvalid and i.indisready as must_be_true from pg_index i where i.indexrelid='public.marketing_events_event_id_key'::regclass;


select indisunique as must_be_true from pg_index where indexrelid='public.marketing_events_event_id_key'::regclass;
