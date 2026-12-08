// Generate read-only operator checks. Never connects to a database.
import { mkdirSync, writeFileSync } from "node:fs";
const dir="supabase/manual/release-20261208";
mkdirSync(dir,{recursive:true});
const write=(name,sql)=>writeFileSync(`${dir}/${name}.sql`,`-- READ ONLY. Run separately at the documented step.\n${sql.trim()}\n`);
const functions={
  "045":["record_reservation_verification(uuid,uuid,text,text)","create_approved_checkout_reservation(uuid,jsonb)","public_availability_snapshot(date,date)"],
  "046":["sync_external_calendar(text,jsonb,timestamp with time zone)"],
  "048":["guest_communication_candidates(timestamp with time zone,uuid,integer)"],
  "049":["confirm_reservation(uuid,text,text)"],
};
const privileges=id=>(functions[id]??[]).map(f=>`select '${f}' as function_name,
  has_function_privilege('anon','public.${f}','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.${f}','execute') as authenticated_must_be_false,
  has_function_privilege('service_role','public.${f}','execute') as service_must_be_true;`).join("\n");
const dependencies={
  "045":["reservation_requests","reservations","admin_profiles","audit_logs","calendar_sources","calendar_blocks","blocked_dates"],
  "046":["calendar_sources","calendar_blocks","calendar_missing_observations","calendar_conflicts","reservations"],
  "047":["marketing_events"],
  "048":["reservation_communications","notifications","seo_audits","reservations"],
  "049":["reservations","reservation_requests","reservation_communications","blocked_dates","calendar_blocks"],
};
const columns={"045":{reservation_requests:["verified_at","verified_by","verification_method","verification_note"],reservations:["approval_request_id"]},"047":{marketing_events:["event_id"]},"048":{reservation_communications:["next_attempt_at"],notifications:["dedupe_key"],seo_audits:["report_hash"]}};
const indexes={"047":["marketing_events_event_id_key"],"048":["notifications_dedupe_key_key","seo_audits_report_hash_key","communications_pending_confirmation","reservations_confirmed_arrival","reservations_confirmed_departure"]};
for(const id of ["045","046","047","048","049"]){
  write(`${id}-before`,`${dependencies[id].map(t=>`select '${t}' as table_name,to_regclass('public.${t}') is not null as must_be_true;`).join("\n")}
-- Preserve these definitions/ACLs with the release evidence for a controlled rollback.
select p.oid::regprocedure as signature,pg_get_functiondef(p.oid) as definition,p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in (${(functions[id]??[]).map(f=>`'${f.split('(')[0]}'`).concat(["'require_reservation_approval'","'release_inactive_direct_booking_block'"]).join(",")});
${Object.entries(columns[id]??{}).map(([table,names])=>`-- Before first application: zero rows; otherwise STOP and compare schema/version.
select table_name,column_name,data_type from information_schema.columns where table_schema='public' and table_name='${table}' and column_name in (${names.map(n=>`'${n}'`).join(",")});`).join("\n")}
${id==='049'?`select to_regprocedure('public.create_approved_checkout_reservation(uuid,jsonb)') is not null as must_be_true;
select count(*)=1 as must_be_true from information_schema.columns where table_schema='public' and table_name='reservation_communications' and column_name='next_attempt_at';`:""}`);
  write(`${id}-after`,`${privileges(id)}
${Object.entries(columns[id]??{}).map(([table,names])=>`select count(*)=${names.length} as must_be_true from information_schema.columns where table_schema='public' and table_name='${table}' and column_name in (${names.map(n=>`'${n}'`).join(",")});`).join("\n")}
${(indexes[id]??[]).map(n=>`select i.indisvalid and i.indisready as must_be_true from pg_index i where i.indexrelid='public.${n}'::regclass;`).join("\n")}
${id==='045'?`select count(*)=2 as must_be_true from pg_trigger where tgrelid='public.reservations'::regclass and not tgisinternal and tgenabled='O' and tgname in ('require_reservation_approval_insert','require_reservation_approval_confirmation');
select jsonb_typeof(public.public_availability_snapshot(current_date,current_date+31)->'ranges')='array' as must_be_true;
-- No historical approval evidence should have been invented.
select count(*) as evidence_rows_expected_zero_during_frozen_cutover from public.reservation_requests where verified_at is not null;`:""}
${id==='046'?`select position('15 minutes' in pg_get_functiondef('public.sync_external_calendar(text,jsonb,timestamptz)'::regprocedure))>0 as must_be_true;
select position('absolu_reservations' in pg_get_functiondef('public.sync_external_calendar(text,jsonb,timestamptz)'::regprocedure))>0 as must_be_true;`:""}
${id==='047'?`select indisunique as must_be_true from pg_index where indexrelid='public.marketing_events_event_id_key'::regclass;`:""}
${id==='048'?`select count(*)<=100 as must_be_true from public.guest_communication_candidates(now(),null,100);
select count(*) as processing_to_investigate from public.reservation_communications where status='processing' and updated_at<now()-interval '30 minutes';`:""}
${id==='049'?`select position('STRIPE_SESSION_MISMATCH' in pg_get_functiondef('public.confirm_reservation(uuid,text,text)'::regprocedure))>0 as must_be_true;
select count(*)=1 as must_be_true from pg_trigger where tgrelid='public.reservations'::regclass and not tgisinternal and tgenabled='O' and tgname='release_inactive_direct_booking_block';
select has_function_privilege('anon','public.release_inactive_direct_booking_block()','execute') as anon_must_be_false,
  has_function_privilege('authenticated','public.release_inactive_direct_booking_block()','execute') as authenticated_must_be_false;
select position('insert into public.reservation_communications' in pg_get_functiondef('public.confirm_reservation(uuid,text,text)'::regprocedure))>0 as must_be_true;
select count(*) as confirmed_direct_without_queued_confirmation_to_investigate from public.reservations r where source='direct' and status='confirmed' and check_out>=current_date and not exists(select 1 from public.reservation_communications c where c.reservation_id=r.id and c.type='confirmation');`:""}`);
}
write("000-inventory",`
select current_database(),current_user,version(),now();
-- STOP if any active/paying dossier has not been reconciled with Stripe.
-- No payment URLs, guest tokens, emails or external iCal URLs in exported evidence.
select r.id,r.statut,r.reservation_id,r.date_arrivee,r.date_depart,r.expires_at,
  v.status,v.payment_status,(v.stripe_checkout_session is not null) as has_stripe_session
from public.reservation_requests r left join public.reservations v on v.id=r.reservation_id
where r.statut in ('accepted','pending_payment') order by r.created_at;
select id,status,payment_status,check_in,check_out,payment_expires_at,
  (stripe_checkout_session is not null) as has_stripe_session
from public.reservations where source='direct' and status='pending_payment';
-- Historical mirrors require review; the migration performs no destructive backfill.
select b.id as block_id,r.id as reservation_id,r.status,b.start_date,b.end_date
from public.blocked_dates b join public.reservations r on b.external_uid=r.id::text
where b.source='direct' and r.source='direct' and r.status in ('cancelled','refunded');
select provider,enabled,status,last_sync,last_successful_sync,suspicious_snapshot,reconciliation_blocked,protected_count
from public.calendar_sources;
select status,count(*) from public.reservation_communications group by status;
select c.relname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('reservations','reservation_requests','reservation_communications','marketing_events','calendar_sources');
select tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname='public'
and tablename in ('reservations','reservation_requests','reservation_communications','marketing_events','calendar_sources');
`);
console.log(`Prepared 11 read-only SQL files in ${dir}`);
