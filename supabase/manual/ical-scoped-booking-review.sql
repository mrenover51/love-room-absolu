-- PREPARATION ONLY. No identifiers or private evidence are embedded.
-- Rehearsal only: always ROLLBACK. A separately authorized production script
-- must be prepared from fresh, verified object identities and operator evidence.
\set ON_ERROR_STOP on
\if :{?scope_authorized}
\else
 do $$begin raise exception 'SCOPED_REHEARSAL_AUTHORIZATION_REQUIRED';end $$;
\endif
select :'scope_authorized'='AUTHORIZE_ISOLATED_SCOPED_REHEARSAL' as allowed \gset
\if :allowed
\else
 do $$begin raise exception 'INCORRECT_SCOPED_REHEARSAL_AUTHORIZATION';end $$;
\endif
begin;
set local lock_timeout='10s';
set local statement_timeout='30s';
select pg_advisory_xact_lock(hashtext('ical:booking'));
select pg_advisory_xact_lock(hashtext('absolu_reservations'));
do $$begin
 if not exists(select 1 from public.blocked_dates where source='manual' and start_date<='2027-01-01' and end_date>='2027-01-04')
  or not exists(select 1 from public.blocked_dates where source='manual' and start_date<='2027-01-23' and end_date>='2027-01-24')
 then raise exception 'DURABLE_VOLUNTARY_CLOSURES_REQUIRED';end if;
end $$;
select public.review_calendar_scope(:'decision_id'::uuid,:'reservation_id'::uuid,:'admin_id'::uuid,
 '2027-01-01','2027-04-01',:'expected_state_sha256',:'owner_note',:'owner_evidence_ref',
 '[{"start":"2027-01-01","end":"2027-01-04"},{"start":"2027-01-07","end":"2027-01-08"},{"start":"2027-01-23","end":"2027-01-24"}]');
select id,status,check_in,check_out,public.calendar_scope_state_hash(r)=:'expected_state_sha256' as original_state_unchanged
 from public.reservations r where id=:'reservation_id'::uuid;
select id,effective_check_in,effective_check_out from public.calendar_effective_reservations where id=:'reservation_id'::uuid;
select public.public_availability_snapshot('2027-01-01','2027-04-01');
rollback;
