import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {localDatabase} from './postgres-fixture.mjs';
const owner='11111111-1111-4111-8111-111111111111',release='22222222-2222-4222-8222-222222222222';
const note='Synthetic owner evidence verifies both extranets and all exact target dates.';
export const evidence={bookingNoOtherStayT1:true,bookingStayVerified:true,jan23Voluntary:true,feb13Inactive:true,currentExtranetsChecked:true,
 airbnbJan23FinancialClear:true,airbnbFeb13FinancialClear:true,
 booking:'fixture-booking-t1',bookingJan7:'fixture-booking-real',bookingJan7Reference:'',bookingJan7Start:'2027-01-07',bookingJan7End:'2027-01-08',airbnbJan23:'fixture-voluntary-jan23',airbnbFeb13:'fixture-inactive-feb13'};
test('final T1 transaction is atomic, preserves history/real stays, and has a guarded inverse',async t=>{
 const db=await localDatabase();
 for(const f of ['supabase/manual/ical-airbnb-reviewed-pair-functions.sql','supabase/manual/ical-final-quarter-functions.sql','tests/fixtures/ical-final-quarter.sql'])await db.exec(readFileSync(f,'utf8'));
 const row=async(sql,params=[]) => (await db.query(sql,params)).rows[0];
 const expected=(await row(`select jsonb_build_object('reservations',(select jsonb_agg(pg_temp.quarter_reservation_guard(r))from reservations r),
  'blocks',(select jsonb_agg(pg_temp.quarter_block_guard(b))from calendar_blocks b),
  'sources',(select jsonb_agg(jsonb_build_object('provider',provider,'urlSha256',encode(sha256(convert_to(import_url,'UTF8')),'hex')))from calendar_sources where provider in('booking','airbnb'))) j`)).j;
 const apply=(proof=evidence)=>db.query('select pg_temp.finish_ical_quarter($1,$2,$3::jsonb,$4::jsonb,$5) receipt',[release,owner,JSON.stringify(expected),JSON.stringify(proof),note]);
 const undo=()=>db.query('select pg_temp.undo_ical_quarter($1,$2,$3)',[release,owner,note]);
 const scenario=(name,fn)=>t.test(name,async()=>{await db.exec('begin');try{await fn();}finally{await db.exec('rollback');}});
 try{
  await scenario('one transaction reaches 26/28/31 with three durable holds and unchanged Booking history',async()=>{
   const before=await row("select * from reservations where reference='LONG-FIXTURE'");
   const receipt=(await apply()).rows[0].receipt;assert.deepEqual(receipt.availableNights,[26,28,31]);
   assert.deepEqual(await row("select * from reservations where reference='LONG-FIXTURE'"),before);
   assert.equal((await row('select count(*)::int n from blocked_dates')).n,3);
   assert.equal((await row('select count(*)::int n from reservations')).n,3,'No fictitious reservation is inserted');
   const hold=await row("select id,reason from blocked_dates where start_date='2027-01-07' and end_date='2027-01-08'");
   assert.match(hold.reason,/Booking/);assert.doesNotMatch(hold.reason,/Airbnb/);
   assert.equal((await row("select provider from calendar_reconciliation_actions where object_id=$1 and action='owner_protected_nights'",[hold.id])).provider,'booking');
   assert.equal((await row("select count(*)::int n from reservation_communications")).n,0);
   // A later loss of the technical Booking mirror cannot release the real stay.
   await db.exec("update calendar_blocks set status='cancelled' where ical_uid='real-fixture'");
   const j=(await row("select public_availability_snapshot('2027-01-07','2027-01-08') j")).j;
   assert.ok(j.ranges.some(x=>x.start<='2027-01-07'&&x.end>'2027-01-07'));
  });
  await scenario('unverified commercial evidence prevents every write',async()=>{
   await db.exec('savepoint failure');await assert.rejects(apply({...evidence,feb13Inactive:false}),/FINAL_COMMERCIAL_PROOFS_REQUIRED/);
   await db.exec('rollback to failure');assert.equal((await row('select count(*)::int n from blocked_dates')).n,0);
  });
  await scenario('a longer real Booking stay refuses the numeric target rather than truncating it',async()=>{await assert.rejects(apply({...evidence,bookingJan7End:'2027-01-09'}),/FINAL_COMMERCIAL_PROOFS_REQUIRED/);});
  await scenario('absence of an active Airbnb reservation cannot substitute for financial confirmation',async()=>{
   await assert.rejects(apply({...evidence,airbnbJan23FinancialClear:false}),/FINAL_AIRBNB_FINANCIAL_REVIEW_REQUIRED/);
  });
  await scenario('unresolved February Airbnb financial obligations prevent the transaction',async()=>{
   await assert.rejects(apply({...evidence,airbnbFeb13FinancialClear:false}),/FINAL_AIRBNB_FINANCIAL_REVIEW_REQUIRED/);
  });
  await scenario('changed source record prevents every release',async()=>{await db.exec("update reservations set admin_notes='Later legitimate operator update' where reference='AIRBNB-FEB';update reservations set updated_at=clock_timestamp()where reference='AIRBNB-FEB'");await assert.rejects(apply(),/FINAL_RESERVATION_CHANGED_OR_LINKED/);});
  await scenario('new pending request refuses the whole operation',async()=>{
   await db.exec("insert into reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut)values('Fixture','Only','new@example.test','0000000000','2027-03-10','2027-03-11',2,'{}',10000,'new')");
   await assert.rejects(apply(),/FINAL_NEW_OCCUPATION_OR_REQUEST/);
  });
  await scenario('late failure rolls back holds, both Airbnb reviews and every audit action',async()=>{
   await db.exec("create function pg_temp.fail_scope()returns trigger language plpgsql as $$begin if not exists(select 1 from public.blocked_dates where start_date='2027-01-07' and end_date='2027-01-08' and reason like 'Occupation Booking%') then raise exception 'BOOKING_STAY_MUST_BE_PROTECTED_FIRST';end if;raise exception 'SYNTHETIC_LATE_FAILURE';end$$;create trigger fixture_late_failure before insert on calendar_scoped_reviews for each row execute function pg_temp.fail_scope();savepoint before_apply");
   await assert.rejects(apply(),/SYNTHETIC_LATE_FAILURE/);await db.exec('rollback to before_apply');
   assert.equal((await row('select count(*)::int n from blocked_dates')).n,0);
   assert.equal((await row("select count(*)::int n from reservations where status='confirmed'")).n,3);
   assert.equal((await row('select count(*)::int n from calendar_reconciliation_actions')).n,0);
  });
  await scenario('inverse restores only the original pair states and retains all safety holds',async()=>{
   await apply();await undo();assert.equal((await row("select count(*)::int n from reservations where status='confirmed'")).n,3);
   assert.equal((await row('select count(*)::int n from blocked_dates')).n,3);
  });
  await scenario('new occupation prevents inverse without touching the new customer',async()=>{
   await apply();await db.exec("insert into calendar_blocks(provider,external_id,ical_uid,start_date,end_date,summary,status,object_kind)values('airbnb','new-customer','new-customer','2027-03-10','2027-03-11','Reserved','confirmed','reservation')");
   await db.exec('savepoint failure');await assert.rejects(undo(),/FINAL_UNDO_NEW_BUSINESS/);await db.exec('rollback to failure');
   assert.equal((await row("select status from calendar_blocks where ical_uid='new-customer'")).status,'confirmed');
  });
  await scenario('new payment request prevents inverse without blocking its legitimate completion',async()=>{
   await apply();await db.exec("insert into reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut,expires_at)values('Fixture','Only','new@example.test','0000000000','2027-03-10','2027-03-11',2,'{}',10000,'pending_payment',now()+interval '1 hour')");
   await assert.rejects(undo(),/FINAL_UNDO_NEW_BUSINESS/);
  });
 }finally{await db.close();}
});
