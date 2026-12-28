-- PREPARATION ONLY. No COMMIT path, no production identifiers or secrets.
\set ON_ERROR_STOP on
\if :{?review_rehearsal}
\else
 do $$begin raise exception 'ISOLATED_AIRBNB_REHEARSAL_AUTHORIZATION_REQUIRED';end $$;
\endif
select :'review_rehearsal'='AUTHORIZE_ISOLATED_AIRBNB_PAIR_ONLY' as allowed \gset
\if :allowed
\else
 do $$begin raise exception 'INCORRECT_AIRBNB_REHEARSAL_SCOPE';end $$;
\endif
begin;
set local lock_timeout='10s';
set local statement_timeout='30s';
\ir ical-airbnb-reviewed-pair-functions.sql
select pg_temp.review_airbnb_pair(:'review_id'::uuid,:'reservation_id'::uuid,:'block_id'::uuid,:'admin_id'::uuid,
 :'decision_kind',:'expected_reservation_sha256',:'expected_block_sha256',:'expected_source_sha256',:'owner_note',:'extranet_evidence_ref');
-- Qualify the inverse in the SAME session; pg_temp functions do not persist.
select pg_temp.reverse_airbnb_pair(:'review_id'::uuid,:'admin_id'::uuid,:'inverse_note');
rollback;
