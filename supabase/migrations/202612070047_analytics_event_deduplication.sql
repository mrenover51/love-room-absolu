-- Rollback: drop index marketing_events_event_id_key; alter table public.marketing_events drop column event_id;
begin;
alter table public.marketing_events add column if not exists event_id uuid;
create unique index if not exists marketing_events_event_id_key on public.marketing_events(event_id);
commit;
