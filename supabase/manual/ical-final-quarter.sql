-- FINAL OPERATOR TEMPLATE. Generated with immutable capture values, never auto-run.
-- SQL Editor compatible: execute the entire file once after explicit authorization.
begin;
set local search_path=public,extensions;
set local timezone='UTC';set local datestyle='ISO,YMD';set local client_encoding='UTF8';
set local lock_timeout='5s';set local statement_timeout='55s';
do $gate$ begin
 if '__AUTHORIZATION__'<>'AUTHORIZE_FINAL_T1_WRITE' then raise exception 'EXPLICIT_FINAL_PRODUCTION_AUTHORIZATION_REQUIRED';end if;
 if current_user<>'postgres' or current_database()<>'postgres' then raise exception 'WRONG_OPERATOR_CONTEXT';end if;
end $gate$;
__LEDGER_GUARD__
__AIRBNB_HELPERS__
__QUARTER_HELPERS__
-- Captured payload SHA-256: __CAPTURE_SHA256__
-- Full-row hashes are bound only after exact captured-field comparisons under
-- lock. No original fingerprint or expected capture value is replaced.
__ACTION__
commit;
