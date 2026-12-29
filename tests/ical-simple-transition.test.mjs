import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {localDatabase} from './postgres-fixture.mjs';
import {simpleFixture,simpleOwner,simpleBatch} from './fixtures/ical-simple-fixture.mjs';
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
test('simple projection package: inactive install, guarded neutral transition and bounded importer',async t=>{
 const db=await localDatabase();
 const row=async(sql,params=[])=>(await db.query(sql,params)).rows[0];
 const scalar=async sql=>(await row(sql)).n;
 const snapshot=()=>row("select public.public_availability_snapshot('2027-01-01','2027-04-01')j");
 const business=()=>row("select jsonb_build_object('reservations',(select jsonb_agg(to_jsonb(r)order by id)from reservations r),'holds',(select jsonb_agg(to_jsonb(b)order by id)from blocked_dates b),'requests',(select coalesce(jsonb_agg(to_jsonb(q)order by id),'[]')from reservation_requests q),'options',(select coalesce(jsonb_agg(to_jsonb(o)order by id),'[]')from reservation_options o))j");
 try{
  const f=await simpleFixture(db),beforeInstall=await business();
  await db.exec(fs.readFileSync('supabase/manual/ical-simple-install.sql','utf8'));
  assert.deepEqual(await business(),beforeInstall);
  assert.equal((await row('select public.calendar_simple_enabled()active')).active,false);
  assert.deepEqual((await db.query('select version from supabase_migrations.schema_migrations order by version')).rows.map(r=>r.version),['202612280053','202612290054']);
  assert.deepEqual((await row("select statements from supabase_migrations.schema_migrations where version='202612280053'")).statements,['UNCHANGED_SYNTHETIC_HISTORY']);
  const activate=(manifest=f.manifest,authorization='AUTHORIZE_ICAL_SIMPLE_ACTIVATION')=>row('select public.activate_calendar_simple($1,$2::jsonb,$3,$4)j',[simpleBatch,JSON.stringify(manifest),simpleOwner,authorization]);
  let tick=Date.now();
  const sync=(p,events,time=null)=>row('select public.sync_external_calendar($1,$2::jsonb,$3::timestamptz)j',[p,JSON.stringify(events.map(e=>({summary:e.kind==='block'?'Not available':'Reserved',sourceFingerprint:sha('https://fixture.invalid/'+p),...e}))),time??new Date(tick=Math.max(Date.now(),tick+1)).toISOString()]);
  const scenario=(name,fn)=>t.test(name,async()=>{await db.exec('begin');try{await fn();}finally{await db.exec('rollback');}});
  await scenario('one transaction archives only technical rows without changing any occupied day or business row',async()=>{
   const before=await business(),occupancy=await row("select public.calendar_occupied_union('2026-12-28','2028-06-29')u");
   const receipt=(await activate()).j;assert.equal(receipt.businessRowsUnchanged,true);assert.equal(receipt.downloads,0);
   assert.equal((await row("select last_successful_sync::text v from calendar_sources where provider='booking'")).v,'2026-08-09 12:00:00+00');
   assert.deepEqual(await business(),before);assert.deepEqual(await row("select public.calendar_occupied_union('2026-12-28','2028-06-29')u"),occupancy);
   assert.equal(await scalar("select count(*)::int n from calendar_technical_archive where kind='reservation'"),22);
   assert.equal(await scalar("select count(*)::int n from calendar_technical_archive where kind='block'"),232);
   const j=(await snapshot()).j;const free=[1,2,3].map(month=>Array.from({length:31},(_,i)=>new Date(Date.UTC(2027,month-1,i+1)).toISOString().slice(0,10)).filter(d=>Number(d.slice(5,7))===month&&!j.ranges.some(r=>r.start<=d&&r.end>d)).length);assert.deepEqual(free,[26,27,31]);
   assert.equal((await row("select count(*)::int n from calendar_active_blocks where start_date<'2026-12-31'and end_date>'2026-12-29'")).n>0,true);
   assert.equal(await scalar('select count(*)::int n from calendar_simple_state'),2);
   assert.equal(await scalar("select count(*)::int n from calendar_active_blocks where provider='airbnb'and ical_uid='genuine-feb'"),1,'No duplicated legacy/current real occupation');
   assert.deepEqual((await activate()).j,receipt,'Activation is idempotent');
  });
  await scenario('authorization, changed metadata and linked client obligations abort without partial archive',async()=>{
   await db.exec('savepoint auth_check');await assert.rejects(activate(f.manifest,'NO'),/EXPLICIT_OPERATOR_AUTHORIZATION/);await db.exec('rollback to auth_check');
   await db.exec('savepoint changed');await db.query("update reservations set total=1,taxes=1 where id=$1",[f.manifest.reservations[1].id]);
   await assert.rejects(activate(),/RESERVATION_DEPENDENCY_OR_STATE/);await db.exec('rollback to changed');
   await db.exec('savepoint linked');await db.query("insert into email_logs(reservation_id,template,recipient_hash,status)values($1,'synthetic','x','sent')",[f.manifest.reservations[1].id]);
   await assert.rejects(activate(),/RESERVATION_DEPENDENCY_OR_STATE/);await db.exec('rollback to linked');
   assert.equal(await scalar('select count(*)::int n from calendar_technical_archive'),0);
  });
  await scenario('stale snapshots and missing inherited protection cannot publish a partial state',async()=>{
   const m=structuredClone(f.manifest);m.snapshots[0].observedAt='2020-01-01T00:00:00Z';
   await assert.rejects(activate(m),/SNAPSHOT_CHANGED_OR_STALE/);
  });
  await scenario('repeated technical snapshots and rotating UIDs create no reservation or historical missing entry',async()=>{
   await activate();const before=await business(),missing=await scalar('select count(*)::int n from calendar_missing_observations');
   for(let i=0;i<5;i++)await sync('booking',f.events.booking.map(e=>({...e,uid:e.uid+'-'+i})));
   assert.deepEqual(await business(),before);assert.equal(await scalar('select count(*)::int n from calendar_missing_observations'),missing);
   assert.equal(await scalar("select count(*)::int n from calendar_simple_state where provider='booking'"),1);
   assert.equal(await scalar("select jsonb_array_length(reservation_events)::int n from calendar_simple_state where provider='booking'"),0);
  });
  await scenario('empty, invalid, stale and changed-source input never release a protected occupation',async()=>{
   await activate();const before=(await row('select technical_ranges::text ranges from calendar_simple_state where provider=$1',['booking'])).ranges;
   const result=(await sync('booking',[])).j;assert.equal(result.suspicious,true);assert.equal(result.decision,'empty_snapshot_review');
   assert.equal((await row("select technical_ranges::text ranges from calendar_simple_state where provider='booking'")).ranges,before);
   await db.exec('savepoint invalid');await assert.rejects(sync('booking',[{uid:'bad',start:'2027-02-02',end:'2027-02-01',kind:'block',cancelled:false}]),/ICAL_EVENT/);await db.exec('rollback to invalid');
   await db.exec('savepoint stale');await assert.rejects(sync('booking',f.events.booking,f.observed),/ICAL_STALE/);await db.exec('rollback to stale');
   await db.exec('savepoint source');await db.query("update calendar_sources set import_url='https://fixture.invalid/changed'where provider='booking'");await assert.rejects(sync('booking',f.events.booking),/ICAL_SOURCE_CHANGED/);await db.exec('rollback to source');
  });
  await scenario('missing real events stay blocked while exact explicit cancellation releases only their external representation',async()=>{
   await activate();const e={uid:'external-real',start:'2027-02-10',end:'2027-02-11',kind:'reservation',cancelled:false};
   await sync('airbnb',[...f.events.airbnb,e]);const r=(await sync('airbnb',f.events.airbnb)).j;
   assert.equal(r.decision,'external_reservation_review');assert.equal(r.suspicious,true);
   assert.equal(await scalar("select jsonb_array_length(reservation_events)::int n from calendar_simple_state where provider='airbnb'"),2);
   await sync('airbnb',[...f.events.airbnb,{...e,cancelled:true}]);assert.equal(await scalar("select jsonb_array_length(reservation_events)::int n from calendar_simple_state where provider='airbnb'"),1);
  });
  await scenario('technical disappearance needs an independent daily observation; a large loss stays a single candidate',async()=>{
   await activate();await db.query("update calendar_simple_state set technical_ranges=datemultirange(daterange('2027-02-10','2027-02-12','[)')),previous_technical_ranges=datemultirange(daterange('2027-02-10','2027-02-12','[)'))where provider='booking'");
   const e={uid:'small',start:'2027-02-11',end:'2027-02-12',kind:'block',cancelled:false};let r=(await sync('booking',[e])).j;assert.equal(r.decision,'independent_snapshot_pending');
   await db.exec("update calendar_simple_state set previous_observed_at=clock_timestamp()-interval '25 hours'where provider='booking'");
   r=(await sync('booking',[e])).j;assert.equal(r.suspicious,false);
   assert.equal((await row("select technical_ranges::text r from calendar_simple_state where provider='booking'")).r,'{[2027-02-11,2027-02-12)}');
   await db.exec("update calendar_simple_state set technical_ranges=datemultirange(daterange('2027-02-01','2027-03-01','[)'))where provider='booking'");
   const before=await business();
   for(let i=0;i<3;i++){r=(await sync('booking',[e])).j;assert.equal(r.decision,'technical_variation_review');}
   assert.equal(await scalar("select count(*)::int n from calendar_simple_state where provider='booking'and candidate is not null"),1);
   const candidate=(await row("select encode(sha256(convert_to(candidate::text,'UTF8')),'hex')sha from calendar_simple_state where provider='booking'")).sha;
   await db.exec('savepoint bad_candidate');await assert.rejects(row('select review_calendar_simple_technical($1,$2,$3,$4,$5)j',['booking','changed',simpleOwner,'Synthetic independent owner proof of a genuine technical calendar change.','AUTHORIZE_ICAL_TECHNICAL_REVIEW']),/CANDIDATE_CHANGED/);await db.exec('rollback to bad_candidate');
   await row('select review_calendar_simple_technical($1,$2,$3,$4,$5)j',['booking',candidate,simpleOwner,'Synthetic independent owner proof of a genuine technical calendar change.','AUTHORIZE_ICAL_TECHNICAL_REVIEW']);
   assert.deepEqual(await business(),before);assert.equal((await row("select technical_ranges::text r from calendar_simple_state where provider='booking'")).r,'{[2027-02-11,2027-02-12)}');
  });
  await scenario('a source-wide technical decision cannot discard a missing real event',async()=>{
   await activate();const e={uid:'retained-real',start:'2027-02-15',end:'2027-02-16',kind:'reservation',cancelled:false};
   await sync('booking',[...f.events.booking,e]);await sync('booking',[{uid:'new-tech',start:'2027-02-20',end:'2027-02-21',kind:'block',cancelled:false}]);
   const before=await row("select reservation_events j from calendar_simple_state where provider='booking'");
   const candidate=(await row("select encode(sha256(convert_to(candidate::text,'UTF8')),'hex')sha from calendar_simple_state where provider='booking'")).sha;
   await db.exec('savepoint real_review');await assert.rejects(row('select review_calendar_simple_technical($1,$2,$3,$4,$5)j',['booking',candidate,simpleOwner,'Synthetic proof cannot authorize disappearance of a real reservation.','AUTHORIZE_ICAL_TECHNICAL_REVIEW']),/NOT_REVIEWABLE/);await db.exec('rollback to real_review');
   assert.deepEqual(await row("select reservation_events j from calendar_simple_state where provider='booking'"),before);
  });
  await scenario('manual approval, active projection checkout, Stripe conflict checks and incoming paid data survive rollback',async()=>{
   await activate();
   const input={p_reference:'DIRECT-LOCAL-SIMPLE',p_check_in:'2027-02-10',p_check_out:'2027-02-11',p_first_name:'Test',p_last_name:'Fixture',p_email:'fixture@example.test',p_phone:'0000000000',p_guest_count:2,p_message:null,p_subtotal:10000,p_extras_total:0,p_taxes:0,p_total:10000,p_expires_at:new Date(Date.now()+3600000).toISOString(),p_options:[]};
   const request=(await row("insert into reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut)values('Fixture','Test','fixture@example.test','0000000000','2027-02-10','2027-02-11',2,'{}',10000,'new')returning id")).id;
   const reject=async(fn,pattern)=>{await db.exec('savepoint rejected_gate');await assert.rejects(fn,pattern);await db.exec('rollback to rejected_gate');};
   await reject(()=>row('select create_approved_checkout_reservation($1,$2::jsonb)id',[request,JSON.stringify(input)]),/MANUAL_APPROVAL_REQUIRED/);
   await reject(()=>row("select record_reservation_verification($1,$2,'sync','')",[request,simpleOwner]),/EXTERNAL_VERIFICATION_FAILED/);
   await row("select record_reservation_verification($1,$2,'manual','Synthetic owner verification of both supplier calendars.')",[request,simpleOwner]);
   await db.query("update reservation_requests set statut='accepted'where id=$1",[request]);
   const e={uid:'race-real',start:input.p_check_in,end:input.p_check_out,kind:'reservation',cancelled:false};
   await sync('airbnb',[...f.events.airbnb,e]);
   await reject(()=>row('select create_approved_checkout_reservation($1,$2::jsonb)id',[request,JSON.stringify(input)]),/DATES_UNAVAILABLE/);
   await sync('airbnb',[...f.events.airbnb,{...e,cancelled:true}]);
   const paidId=(await row('select create_approved_checkout_reservation($1,$2::jsonb)id',[request,JSON.stringify(input)])).id;
   await db.query("update reservation_requests set statut='pending_payment',reservation_id=$2 where id=$1",[request,paidId]);
   await db.query("update reservations set stripe_checkout_session='cs_fixture_simple'where id=$1",[paidId]);
   await reject(()=>row('select confirm_reservation($1,$2,$3)ok',[paidId,'cs_wrong','pi_fixture']),/STRIPE_SESSION_MISMATCH/);
   const overlap=(await sync('airbnb',[...f.events.airbnb,e])).j;assert.equal(overlap.decision,'reservation_overlap_review');
   await reject(()=>row('select confirm_reservation($1,$2,$3)ok',[paidId,'cs_fixture_simple','pi_fixture']),/DATES_UNAVAILABLE/);
   await reject(()=>row('select admin_move_reservation($1,$2,$3)ok',[paidId,'2027-04-20','2027-04-21']),/DATES_UNAVAILABLE/);
   await sync('airbnb',[...f.events.airbnb,{...e,cancelled:true}]);
   assert.equal((await row('select confirm_reservation($1,$2,$3)ok',[paidId,'cs_fixture_simple','pi_fixture'])).ok,true);
   assert.equal((await row('select confirm_reservation($1,$2,$3)ok',[paidId,'cs_fixture_simple','pi_fixture'])).ok,false);
   const before=await business();await row('select rollback_calendar_simple($1,$2,$3)j',[simpleBatch,simpleOwner,'AUTHORIZE_ICAL_SIMPLE_ROLLBACK']);assert.deepEqual(await business(),before);
   assert.equal((await row('select payment_status::text s from reservations where id=$1',[paidId])).s,'paid');
  });
  await scenario('rollback refuses to expose an external occupation received after activation',async()=>{
   await activate();await sync('airbnb',[...f.events.airbnb,{uid:'new-after-transition',start:'2027-02-05',end:'2027-02-06',kind:'reservation',cancelled:false}]);
   await db.exec('savepoint unsafe_rollback');await assert.rejects(row('select rollback_calendar_simple($1,$2,$3)j',[simpleBatch,simpleOwner,'AUTHORIZE_ICAL_SIMPLE_ROLLBACK']),/WOULD_RELEASE_NEW_OCCUPATION/);await db.exec('rollback to unsafe_rollback');
   assert.equal((await row('select calendar_simple_enabled()active')).active,true);
  });
  await scenario('owner decisions remain authoritative and ambiguous returning dates are held',async()=>{
   await activate();const before=await business();await sync('airbnb',f.events.airbnb);assert.deepEqual(await business(),before);
   const e={...f.events.airbnb.find(e=>e.uid==='owner-jan'),start:'2027-01-25',end:'2027-01-26'};
   const r=(await sync('airbnb',[...f.events.airbnb.filter(e=>e.uid!=='owner-jan'),e])).j;assert.equal(r.suspicious,true);assert.equal(r.decision,'owner_decision_conflict');
   assert.equal((await row("select status::text s from reservations where id=$1",[f.reviewedId])).s,'cancelled');
  });
  await scenario('archive rows are frozen, anonymous/service operators cannot activate, and rollback keeps incoming business data',async()=>{
   await activate();await db.exec('savepoint frozen');await assert.rejects(db.query("update reservations set message='changed'where id=$1",[f.longId]),/ARCHIVED_OBJECT_READ_ONLY/);await db.exec('rollback to frozen');
   for(const role of ['anon','authenticated','service_role'])assert.equal((await row("select has_function_privilege($1,'public.activate_calendar_simple(uuid,jsonb,uuid,text)','execute')allowed",[role])).allowed,false);
   const before=await business();await row('select public.rollback_calendar_simple($1,$2,$3)j',[simpleBatch,simpleOwner,'AUTHORIZE_ICAL_SIMPLE_ROLLBACK']);assert.deepEqual(await business(),before);assert.equal((await row('select calendar_simple_enabled()active')).active,false);
  });
 }finally{await db.close();}
});
