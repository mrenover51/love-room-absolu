import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {localDatabase} from './postgres-fixture.mjs';
const owner='11111111-1111-4111-8111-111111111111',reviewId='22222222-2222-4222-8222-222222222222';
const note='Synthetic owner extranet evidence confirms the exact historical object and full stay.';
test('Airbnb explicit pair review and inverse are transactional and preserve financial/client data',async t=>{
 const db=await localDatabase();
 await db.exec(readFileSync('supabase/manual/ical-airbnb-reviewed-pair-functions.sql','utf8'));
 await db.exec(`insert into auth.users values('${owner}');insert into admin_profiles(user_id,role)values('${owner}','owner');
  update calendar_sources set enabled=true,import_url='https://fixture.invalid/airbnb' where provider='airbnb';
  insert into reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider,ical_uid)
  values('AIRBNB-FIXTURE','2027-02-13','2027-02-14',1,'Fixture','Only','fixture@example.test','0000000000',2,0,0,0,0,'eur','paid','confirmed','airbnb','airbnb','fixture');
  insert into calendar_blocks(provider,external_id,ical_uid,start_date,end_date,summary,status,object_kind)values('airbnb','fixture','fixture','2027-02-13','2027-02-14','Reserved','confirmed','reservation');`);
 const row=async(sql,params=[]) => (await db.query(sql,params)).rows[0];
 const r=(await row('select id from reservations')).id,b=(await row('select id from calendar_blocks')).id;
 const hashes=async()=>row('select calendar_scope_state_hash(r) rh,pg_temp.airbnb_block_hash(b) bh from reservations r,calendar_blocks b where r.id=$1 and b.id=$2',[r,b]);
 const apply=async(kind='proven_inactive',h=undefined)=>{h??=await hashes();const s=(await row("select encode(sha256(convert_to('https://fixture.invalid/airbnb','UTF8')),'hex') h")).h;return db.query('select pg_temp.review_airbnb_pair($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',[reviewId,r,b,owner,kind,h.rh,h.bh,s,note,'fixture-extranet-proof']);};
 const reverse=()=>db.query('select pg_temp.reverse_airbnb_pair($1,$2,$3)',[reviewId,owner,note]);
 const scenario=(name,fn)=>t.test(name,async()=>{await db.exec('begin');try{await fn();}finally{await db.exec('rollback');}});
 try{
  await scenario('inactive review and inverse preserve dates, money, identity and histories',async()=>{
   const before=await row('select * from reservations where id=$1',[r]);await apply();
   const after=await row('select * from reservations where id=$1',[r]);assert.equal(after.status,'cancelled');
   for(const k of Object.keys(before).filter(k=>!['status','sync_status','updated_at'].includes(k)))assert.deepEqual(after[k],before[k],k);
   assert.equal((await row('select status from calendar_blocks where id=$1',[b])).status,'cancelled');
   await reverse();const restored=await row('select * from reservations where id=$1',[r]);
   for(const k of Object.keys(before).filter(k=>k!=='updated_at'))assert.deepEqual(restored[k],before[k],k);
   assert.equal((await row('select count(*)::int n from calendar_reconciliation_actions')).n,2);
   assert.equal((await row('select count(*)::int n from reservation_communications')).n,0);
  });
  await scenario('voluntary closure requires stable manual cover',async()=>{await assert.rejects(apply('voluntary_closure'),/AIRBNB_DURABLE_CLOSURE_REQUIRED/);});
  await scenario('voluntary conversion never opens its night',async()=>{
   await db.exec("insert into blocked_dates(start_date,end_date,source,reason)values('2027-02-13','2027-02-14','manual','Voluntary fixture')");
   await apply('voluntary_closure');const j=(await row("select public_availability_snapshot('2027-02-13','2027-02-14') j")).j;
   assert.ok(j.ranges.some(x=>x.start<='2027-02-13'&&x.end>'2027-02-13'));
  });
  await scenario('stale hashes refuse changes',async()=>{await assert.rejects(apply('proven_inactive',{rh:'0'.repeat(64),bh:'0'.repeat(64)}),/AIRBNB_PAIR_CHANGED_OR_BUSINESS_LINKED/);});
  await scenario('stored Stripe session and generated alias prevent review',async()=>{await db.exec("update reservations set stripe_checkout_session='cs_test_fixture'");assert.equal((await row('select stripe_checkout_session_id from reservations')).stripe_checkout_session_id,'cs_test_fixture');await assert.rejects(apply(),/AIRBNB_PAIR_CHANGED_OR_BUSINESS_LINKED/);});
  await scenario('changed feed URL refuses old evidence',async()=>{await db.exec("update calendar_sources set import_url='https://fixture.invalid/changed' where provider='airbnb'");await assert.rejects(apply(),/AIRBNB_SOURCE_CHANGED/);});
  await scenario('linked communications prevent review',async()=>{await db.query("insert into reservation_communications(reservation_id,type,status)values($1,'confirmation','pending')",[r]);await assert.rejects(apply(),/AIRBNB_PAIR_CHANGED_OR_BUSINESS_LINKED/);});
  await scenario('changed state refuses inverse without overwrite',async()=>{await apply();await db.exec("update reservations set admin_notes='Later legitimate operator note'");await assert.rejects(reverse(),/AIRBNB_INVERSE_STATE_CHANGED/);});
  await scenario('new occupied row prevents inverse and remains untouched',async()=>{
   await apply();await db.exec(`insert into reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider)
    values('NEW-REAL','2027-02-13','2027-02-14',1,'Fixture','Real','real@example.test','0000000000',2,10000,0,0,10000,'eur','paid','confirmed','booking','booking')`);
   await assert.rejects(reverse(),/AIRBNB_INVERSE_NEW_OCCUPATION/);
  });
  await scenario('new external occupation without a reservation row prevents inverse',async()=>{
   await apply();await db.exec("insert into calendar_blocks(provider,external_id,ical_uid,start_date,end_date,summary,status,object_kind)values('booking','new-real','new-real','2027-02-13','2027-02-14','Reserved','confirmed','reservation')");
   await assert.rejects(reverse(),/AIRBNB_INVERSE_NEW_OCCUPATION/);
  });
  await scenario('new unexpired payment request prevents inverse',async()=>{
   await apply();await db.exec("insert into reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut,expires_at)values('Fixture','Only','new@example.test','0000000000','2027-02-13','2027-02-14',2,'{}',10000,'pending_payment',now()+interval '1 hour')");
   await assert.rejects(reverse(),/AIRBNB_INVERSE_NEW_OCCUPATION/);
  });
 }finally{await db.close();}
});
