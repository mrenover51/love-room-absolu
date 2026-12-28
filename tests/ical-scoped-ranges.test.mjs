import test from 'node:test';
import assert from 'node:assert/strict';
import {localDatabase} from './postgres-fixture.mjs';
const owner='11111111-1111-4111-8111-111111111111';
const decision='22222222-2222-4222-8222-222222222222';
const note='Synthetic owner evidence reviewed for this bounded period only.';
const guards=[{start:'2027-01-01',end:'2027-01-04'},{start:'2027-01-07',end:'2027-01-08'},{start:'2027-01-23',end:'2027-01-24'}];

test('bounded Booking decisions preserve history, independent occupation, permissions and fail-closed invalidation',async t=>{
 let before;
 const seed=`insert into reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider,ical_uid)
 values('LONG-FIXTURE','2026-12-21','2027-09-17',270,'Fixture','Only','fixture@example.test','0000000000',2,0,0,0,0,'eur','unpaid','confirmed','booking','booking','long-fixture');`;
 const db=await localDatabase({beforeMigration:async(db,file)=>{
  if(file.startsWith('202612280052')){
   await db.exec(seed);before=(await db.query('select * from reservations')).rows;
  }
 }});
 const rows=async(sql,params=[]) => (await db.query(sql,params)).rows;
 const ranges=()=>rows("select effective_check_in::text s,effective_check_out::text e from calendar_effective_reservations where reference='LONG-FIXTURE' order by 1");
 const id=(await rows("select id from reservations where reference='LONG-FIXTURE'"))[0].id;
 const hash=async()=>(await rows('select calendar_scope_state_hash(r) h from reservations r where id=$1',[id]))[0].h;
 const review=(h,preserve=guards)=>db.query('select review_calendar_scope($1,$2,$3,\'2027-01-01\',\'2027-04-01\',$4,$5,\'fixture-proof-v1\',$6::jsonb)',[decision,id,owner,h,note,JSON.stringify(preserve)]);
 const scenario=async(name,fn)=>t.test(name,async()=>{await db.exec('begin');try{await fn();}finally{await db.exec('rollback');}});
 try{
  assert.deepEqual(await rows('select * from reservations'),before,'Migration itself changes no reservation field');
  assert.deepEqual(await ranges(),[{s:'2026-12-21',e:'2027-09-17'}],'Empty decisions release no night');
  await db.exec(`insert into auth.users values('${owner}');insert into admin_profiles(user_id,role) values('${owner}','owner');
   update calendar_sources set enabled=true,import_url='https://fixture.invalid/feed' where provider='booking';
   insert into calendar_blocks(provider,external_id,ical_uid,start_date,end_date,summary,status,object_kind)
    values('booking','long-fixture','long-fixture','2026-12-21','2026-12-28','Closed','confirmed','technical_block'),
    ('booking','real-fixture','real-fixture','2027-01-07','2027-01-08','Real Booking occupied night','confirmed','reservation');
   insert into blocked_dates(start_date,end_date,source,reason) values('2027-01-01','2027-01-04','manual','Voluntary'),('2027-01-23','2027-01-24','manual','Voluntary');`);
  await scenario('owner review opens only 90 verified days and achieves 26/28/31 with independent protections',async()=>{
   await review(await hash());
   assert.deepEqual(await ranges(),[{s:'2026-12-21',e:'2027-01-01'},{s:'2027-04-01',e:'2027-09-17'}]);
   assert.deepEqual(await rows('select * from reservations'),before,'No cancellation, payment or date mutation');
   const snapshot=(await rows("select public_availability_snapshot('2027-01-01','2027-04-01') j"))[0].j;
   const counts=[0,0,0];
   for(let d=new Date('2027-01-01T00:00:00Z');d<new Date('2027-04-01T00:00:00Z');d.setUTCDate(d.getUTCDate()+1)){
    const s=d.toISOString().slice(0,10);if(!snapshot.ranges.some(r=>r.start<=s&&s<r.end))counts[d.getUTCMonth()]++;
   }
   assert.deepEqual(counts,[26,28,31]);
   await review(await hash());assert.equal((await rows('select count(*)::int n from calendar_scoped_reviews'))[0].n,1);
   assert.equal((await rows('select count(*)::int n from calendar_reconciliation_actions'))[0].n,1);
  });
  await scenario('missing protection refuses the decision atomically',async()=>{
   await db.exec("delete from blocked_dates where start_date='2027-01-23'");
   await assert.rejects(review(await hash()),/SCOPED_REVIEW_PROTECTION_MISSING/);
  });
  await scenario('stale state refuses the decision',async()=>{await assert.rejects(review('a'.repeat(64)),/SCOPED_REVIEW_PRECONDITION_FAILED/);});
  await scenario('full-row fingerprint is stable across session timezone and date style',async()=>{
   const h=await hash();await db.exec("set local timezone='Pacific/Honolulu';set local datestyle='SQL,DMY'");
   assert.equal(await hash(),h);
  });
  await scenario('approved checkout and legitimate confirmation use the same bounded ranges and preserve payment guards',async()=>{
   await review(await hash());
   const request=(await rows(`insert into reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut)
    values('Fixture','Only','fixture@example.test','0000000000','2027-02-10','2027-02-11',2,'{}',10000,'new') returning id`))[0].id;
   await db.query('select record_reservation_verification($1,$2,\'manual\',$3)',[request,owner,note]);
   await db.query("update reservation_requests set statut='accepted' where id=$1",[request]);
   const input={p_reference:'NEW-DIRECT',p_check_in:'2027-02-10',p_check_out:'2027-02-11',p_first_name:'Fixture',p_last_name:'Only',p_email:'fixture@example.test',p_phone:'0000000000',p_guest_count:2,p_message:null,p_subtotal:10000,p_extras_total:0,p_taxes:0,p_total:10000,p_expires_at:new Date(Date.now()+3600000).toISOString(),p_options:[]};
   const reservation=(await rows('select create_approved_checkout_reservation($1,$2::jsonb) id',[request,JSON.stringify(input)]))[0].id;
   await db.query("update reservation_requests set statut='pending_payment',reservation_id=$2 where id=$1",[request,reservation]);
   await db.query("update reservations set stripe_checkout_session='cs_test_scoped' where id=$1",[reservation]);
   await db.exec('savepoint mismatch');
   await assert.rejects(db.query("select confirm_reservation($1,'wrong_session','pi_test')",[reservation]),/STRIPE_SESSION_MISMATCH/);
   await db.exec('rollback to mismatch;release mismatch');
   assert.equal((await rows("select confirm_reservation($1,'cs_test_scoped','pi_test') ok",[reservation]))[0].ok,true);
   assert.equal((await rows("select confirm_reservation($1,'cs_test_scoped','pi_test') ok",[reservation]))[0].ok,false);
   assert.equal((await rows('select count(*)::int n from reservation_communications where reservation_id=$1',[reservation]))[0].n,1);
   const snapshot=(await rows("select public_availability_snapshot('2027-02-10','2027-02-11') j"))[0].j;
   assert.ok(snapshot.ranges.some(r=>r.start<='2027-02-10'&&r.end>'2027-02-10'),'New genuine booking remains blocking');
  });
  for(const [name,sql]of [
   ['source URL changed',"update calendar_sources set import_url='https://fixture.invalid/changed' where provider='booking'"],
   ['original row changed',"update reservations set total=1,subtotal=1 where reference='LONG-FIXTURE'"],
   ['guest identity changed without timestamp update',"update reservations set guest_email='real@example.test' where reference='LONG-FIXTURE'"],
   ['new linked communication',"insert into reservation_communications(reservation_id,type,status) select id,'confirmation','pending' from reservations where reference='LONG-FIXTURE'"],
   ['contradictory real event',"update calendar_blocks set object_kind='reservation' where ical_uid='long-fixture'"]
  ])await scenario(name+' invalidates opening without rewriting evidence',async()=>{
   await review(await hash());await db.exec(sql);assert.deepEqual(await ranges(),[{s:'2026-12-21',e:'2027-09-17'}]);
   assert.equal((await rows('select count(*)::int n from calendar_scoped_reviews'))[0].n,1);
  });
  await scenario('reversal preserves every independent new reservation',async()=>{
   await review(await hash());
   await db.exec(seed.replaceAll('LONG-FIXTURE','NEW-REAL').replaceAll('long-fixture','new-real').replaceAll('2026-12-21','2027-02-10').replaceAll('2027-09-17','2027-02-11').replace(',270,',',1,'));
   const newRow=(await rows("select * from reservations where reference='NEW-REAL'"))[0];
   await db.query('select revoke_calendar_scope($1,$2,$3)',[decision,owner,note]);
   assert.deepEqual((await rows("select * from reservations where reference='NEW-REAL'"))[0],newRow);
   assert.deepEqual(await ranges(),[{s:'2026-12-21',e:'2027-09-17'}]);
  });
  for(const role of ['anon','authenticated']){
   const r=(await rows("select has_table_privilege($1,'calendar_effective_reservations','select') v,has_table_privilege($1,'calendar_scoped_reviews','insert,update,delete') w,has_function_privilege($1,'review_calendar_scope(uuid,uuid,uuid,date,date,text,text,text,jsonb)','execute') x",[role]))[0];
   assert.deepEqual(r,{v:false,w:false,x:false});
  }
 }finally{await db.close();}
});
