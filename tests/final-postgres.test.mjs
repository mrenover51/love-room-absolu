import test from "node:test";
import assert from "node:assert/strict";
import { localDatabase } from "./postgres-fixture.mjs";
import { readFile } from "node:fs/promises";

test("release operator SQL: before/after checks execute at each migration boundary",async()=>{
  let checked=0;
  async function check(db,file,step){
    const id=file.match(/^2026120700(45|46|47|48|49)_/)?.[1];
    if(!id)return;
    if(id==='45'&&step==='before')await db.exec(await readFile('supabase/manual/release-20261208/000-inventory.sql','utf8'));
    const results=await db.exec(await readFile(`supabase/manual/release-20261208/0${id}-${step}.sql`,'utf8'));
    for(const result of results)for(const row of result.rows){
      for(const [key,value] of Object.entries(row)){
        if(key.endsWith('must_be_true'))assert.equal(value,true,`${file} ${step} ${key}`);
        if(key.endsWith('must_be_false'))assert.equal(value,false,`${file} ${step} ${key}`);
      }
    }
    checked++;
  }
  const db=await localDatabase({beforeMigration:(db,file)=>check(db,file,'before'),afterMigration:(db,file)=>check(db,file,'after')});
  try{assert.equal(checked,10);}finally{await db.close();}
});

test("PostgreSQL local: migrations and manual approval guards", async () => {
  const db = await localDatabase();
  try {
    const privileges=await db.query("select has_function_privilege('anon','public.public_availability_snapshot(date,date)','EXECUTE') allowed");
    assert.equal(privileges.rows[0].allowed,false);
    const input={p_reference:"TEST-ONLY",p_check_in:"2030-01-05",p_check_out:"2030-01-07",p_first_name:"Test",p_last_name:"Fixture",p_email:"fixture@example.test",p_phone:"0000000000",p_guest_count:2,p_message:null,p_subtotal:10000,p_extras_total:0,p_taxes:0,p_total:10000,p_expires_at:"2030-01-08T00:00:00Z",p_options:[]};
    await assert.rejects(db.query(`select public.create_checkout_reservation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,Object.values(input)),/MANUAL_APPROVAL_REQUIRED/);
    const {rows:[{id:admin}]}=await db.query("insert into auth.users values(gen_random_uuid()) returning id");
    await db.query("insert into public.admin_profiles(user_id,role) values($1,'admin')",[admin]);
    const {rows:[{id:request}]}=await db.query(`insert into public.reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut) values('Fixture','Test','fixture@example.test','0000000000','2030-01-05','2030-01-07',2,'{}',10000,'new') returning id`);
    await assert.rejects(db.query("select public.create_approved_checkout_reservation($1,$2)",[request,input]),/MANUAL_APPROVAL_REQUIRED/);
    await db.query("select public.record_reservation_verification($1,$2,'manual','Plateformes Booking et Airbnb contrôlées pour ces dates')",[request,admin]);
    await db.query("update public.reservation_requests set statut='accepted' where id=$1",[request]);
    const {rows:[{id:reservation}]}=await db.query("select public.create_approved_checkout_reservation($1,$2) id",[request,input]);
    await db.query("update public.reservation_requests set statut='pending_payment',reservation_id=$2 where id=$1",[request,reservation]);
    await assert.rejects(db.query("select public.create_approved_checkout_reservation($1,$2)",[request,input]),/MANUAL_APPROVAL_REQUIRED/);
    const {rows:[{id:second}]}=await db.query("insert into public.reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut) values('Fixture','Test','fixture@example.test','0000000000','2030-01-05','2030-01-07',2,'{}',10000,'new') returning id");
    await db.query("select public.record_reservation_verification($1,$2,'manual','Plateformes contrôlées avant seconde demande de test')",[second,admin]);
    await db.query("update public.reservation_requests set statut='accepted' where id=$1",[second]);
    await assert.rejects(db.query("select public.create_approved_checkout_reservation($1,$2)",[second,{...input,p_reference:"TEST-SECOND"}]),/DATES_UNAVAILABLE/);
    await db.query("update public.reservations set stripe_checkout_session='cs_test_fixture' where id=$1",[reservation]);
    await assert.rejects(db.query("select public.confirm_reservation($1,null,'pi_fixture')",[reservation]),/STRIPE_SESSION_MISMATCH/);
    await db.query("insert into public.calendar_blocks(provider,external_id,ical_uid,start_date,end_date,summary,status,object_kind) values('booking','conflict','conflict','2030-01-06','2030-01-08','Fixture','confirmed','reservation')");
    await assert.rejects(db.query("select public.confirm_reservation($1,'cs_test_fixture','pi_fixture')",[reservation]),/DATES_UNAVAILABLE/);
    const {rows:[{data:snapshot}]}=await db.query("select public.public_availability_snapshot('2030-01-05','2030-01-08') data");
    assert.ok(snapshot.ranges.some(r=>r.start==='2030-01-06'));
    assert.doesNotMatch(JSON.stringify(snapshot),/fixture@example|guest_email|import_url/);
    await db.query("delete from public.calendar_blocks where ical_uid='conflict'");
    await db.query("insert into public.blocked_dates(start_date,end_date,source,external_uid,reason) values('2030-01-05','2030-01-07','direct',$1,'Own mirror fixture')",[reservation]);
    await db.query("update public.reservations set stripe_checkout_session='cs_test_fixture' where id=$1",[reservation]);
    await assert.rejects(db.query("select public.confirm_reservation($1,'cs_other_fixture','pi_fixture')",[reservation]),/STRIPE_SESSION_MISMATCH/);
    await db.exec(`create function public.fixture_fail_outbox() returns trigger language plpgsql as $$ begin raise exception 'FIXTURE_OUTBOX_FAILURE'; end $$;
      create trigger fixture_fail_outbox before insert on public.reservation_communications for each row execute function public.fixture_fail_outbox();`);
    await assert.rejects(db.query("select public.confirm_reservation($1,'cs_test_fixture','pi_fixture')",[reservation]),/FIXTURE_OUTBOX_FAILURE/);
    assert.equal((await db.query("select status from public.reservations where id=$1",[reservation])).rows[0].status,'pending_payment');
    assert.equal((await db.query("select statut from public.reservation_requests where id=$1",[request])).rows[0].statut,'pending_payment');
    await db.exec("drop trigger fixture_fail_outbox on public.reservation_communications; drop function public.fixture_fail_outbox()");
    assert.equal((await db.query("select public.confirm_reservation($1,'cs_test_fixture','pi_fixture') ok",[reservation])).rows[0].ok,true);
    assert.equal((await db.query("select statut from public.reservation_requests where id=$1",[request])).rows[0].statut,'confirmed');
    assert.equal((await db.query("select count(*)::int n from public.reservation_communications where reservation_id=$1 and type='confirmation' and status='pending'",[reservation])).rows[0].n,1);
    assert.equal((await db.query("select public.confirm_reservation($1,'cs_test_fixture','pi_fixture') ok",[reservation])).rows[0].ok,false);
    assert.equal((await db.query("select count(*)::int n from public.reservation_communications where reservation_id=$1 and type='confirmation'",[reservation])).rows[0].n,1);
    assert.equal((await db.query("select count(*)::int count from public.audit_logs where action='reservation_request.verify'")).rows[0].count,2);
    await db.query("insert into public.blocked_dates(start_date,end_date,source,external_uid,reason) values('2030-01-05','2030-01-07','manual','fixture-independent','Independent closure')");
    await db.query("update public.reservations set payment_status='partially_refunded' where id=$1",[reservation]);
    assert.equal((await db.query("select count(*)::int n from public.blocked_dates where source='direct' and external_uid=$1",[reservation])).rows[0].n,1);
    await db.query("update public.reservations set status='refunded',payment_status='refunded' where id=$1",[reservation]);
    assert.equal((await db.query("select count(*)::int n from public.blocked_dates where source='direct' and external_uid=$1",[reservation])).rows[0].n,0);
    assert.equal((await db.query("select count(*)::int n from public.blocked_dates where source='manual' and external_uid='fixture-independent'")).rows[0].n,1);
    await db.query("insert into public.blocked_dates(start_date,end_date,source,external_uid,reason) values('2030-01-05','2030-01-07','direct',$1,'Cancellation fixture')",[reservation]);
    await db.query("update public.reservations set status='cancelled' where id=$1",[reservation]);
    assert.equal((await db.query("select count(*)::int n from public.blocked_dates where source='direct' and external_uid=$1",[reservation])).rows[0].n,0);
  } finally { await db.close(); }
});

test("PostgreSQL local: safe iCal reconciliation and independent disappearance observations", async () => {
  const db=await localDatabase();
  try{
    const events=Array.from({length:3},(_,i)=>({uid:`fixture-${i}`,start:`2031-02-0${1+i*2}`,end:`2031-02-0${2+i*2}`,summary:"Reservation fixture",kind:"reservation",cancelled:false,reference:`EXT-TEST-${i}`,email:`test-${i}@invalid.local`}));
    const sync=async(list,time)=>(await db.query("select public.sync_external_calendar('booking',$1,$2) data",[list,time])).rows[0].data;
    const first=await sync(events,"2026-12-07T05:00:00Z");assert.equal(first.imported,3);
    const unchanged=await sync(events,"2026-12-07T05:01:00Z");assert.equal(unchanged.updated,0);
    const empty=await sync([],"2026-12-07T05:02:00Z");assert.equal(empty.suspicious,true);assert.equal(empty.cancelled,0);
    assert.equal((await db.query("select count(*)::int n from public.calendar_blocks where status='confirmed'")).rows[0].n,3);
    await sync(events.slice(0,2),"2026-12-07T05:03:00Z");
    const retry=await sync(events.slice(0,2),"2026-12-07T05:04:00Z");assert.equal(retry.cancelled,0);
    assert.equal((await db.query("select consecutive_count n from public.calendar_missing_observations where ical_uid='fixture-2'")).rows[0].n,1);
    const sameDay=await sync(events.slice(0,2),"2026-12-07T05:19:00Z");assert.equal(sameDay.cancelled,0);
    const independent=await sync(events.slice(0,2),"2026-12-08T05:19:00Z");assert.equal(independent.cancelled,0);
    assert.equal(independent.decision,"manual_customer_review_required");
    assert.equal((await db.query("select status from public.reservations where ical_uid='fixture-2'")).rows[0].status,"confirmed");
    assert.equal((await db.query("select consecutive_count n from public.calendar_missing_observations where ical_uid='fixture-2'")).rows[0].n,2);
    // A suspect/failed source cannot serve as verification even if it succeeded before.
    await db.query("update public.calendar_sources set enabled=true,status='error',last_successful_sync=now(),suspicious_snapshot=true where provider='booking'");
    const {rows:[{id:admin}]}=await db.query("insert into auth.users values(gen_random_uuid()) returning id");
    await db.query("insert into public.admin_profiles(user_id,role) values($1,'admin')",[admin]);
    await assert.rejects(db.query("select public.record_reservation_verification(gen_random_uuid(),$1,'sync','')",[admin]),/EXTERNAL_VERIFICATION_FAILED/);
  }finally{await db.close();}
});

test("PostgreSQL local: due communication candidates paginate and keep H-48 and old queued confirmations",async()=>{
  const db=await localDatabase();
  try{
    await db.exec(`insert into public.reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source)
      select 'DUE-'||i,'2032-03-29'::date,'2032-03-31'::date,2,'Fixture','Test','fixture@example.test','0000000000',2,10000,0,0,10000,'eur','paid','confirmed','booking' from generate_series(1,205) i;
      insert into public.reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source)
      select 'OLD-'||i,'2020-01-01'::date,'2020-01-02'::date,1,'Fixture','Test','fixture@example.test','0000000000',2,10000,0,0,10000,'eur','paid','confirmed','booking' from generate_series(1,100) i;
      insert into public.reservation_communications(reservation_id,type,status) select id,'confirmation','pending' from public.reservations where reference='OLD-1';`);
    const ids=[];let after=null;
    do{
      const {rows}=await db.query("select * from public.guest_communication_candidates('2032-03-27T15:00:00Z',$1,100)",[after]);
      if(!rows.length)break;ids.push(...rows.map(x=>x.id));after=rows.at(-1).id;
    }while(true);
    assert.equal(ids.length,206);assert.equal(new Set(ids).size,206);
    assert.ok(ids.includes((await db.query("select id from public.reservations where reference='OLD-1'")).rows[0].id));
  }finally{await db.close();}
});
