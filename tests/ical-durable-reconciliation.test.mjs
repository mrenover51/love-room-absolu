import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {localDatabase} from './postgres-fixture.mjs';
import {adminAvailabilityEvents} from '../lib/calendar/admin-availability.ts';
import {calendarHealthLabel,isHealthySync} from '../lib/calendar/health.ts';

const day=n=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
const time=(n=0,hour='06:00:00')=>`${day(-12+n)}T${hour}Z`;
const event=(uid,start=day(30),end=day(32),kind='block',cancelled=false)=>({uid,start,end,kind,cancelled,summary:kind==='block'?'CLOSED - Not available':'Reserved',reference:`FIX-${uid}`,email:`${uid}@example.test`});
const owner='11111111-1111-4111-8111-111111111111';

test('additive migration preserves deployed business functions and denies client mutation privileges',async()=>{
  const names=['public_availability_snapshot','create_checkout_reservation','create_approved_checkout_reservation','confirm_reservation','record_reservation_verification'];
  let before,after;
  const definitions=async db=>(await db.query('select proname,pg_get_functiondef(oid) definition from pg_proc where proname=any($1) order by proname',[names])).rows;
  const db=await localDatabase({beforeMigration:async(db,file)=>{if(file.startsWith('202612260050'))before=await definitions(db);},afterMigration:async(db,file)=>{if(file.startsWith('202612260050'))after=await definitions(db);}});
  try{
    assert.deepEqual(after,before,'050 itself must still preserve the deployed business functions');
    const audit=(await db.query("select has_table_privilege('authenticated','public.calendar_reconciliation_actions','insert') allowed")).rows[0];
    assert.equal(audit.allowed,false);
    for(const file of ['preflight','postflight']){
      const results=await db.exec(readFileSync(`supabase/manual/ical-reconciliation-${file}.sql`,'utf8'));
      for(const result of results)for(const row of result.rows)for(const [name,value] of Object.entries(row)){
        if(name.endsWith('must_be_false'))assert.equal(value,false,name);
        if(name.endsWith('must_be_true'))assert.equal(value,true,name);
      }
    }
    for(const name of ['sync_external_calendar','review_legacy_technical_reservation','acknowledge_retained_calendar_customer','approve_calendar_reconciliation_baseline']){
      const {rows:[row]}=await db.query("select prosecdef,proconfig,has_function_privilege('anon',oid,'execute') anon,has_function_privilege('authenticated',oid,'execute') client from pg_proc where proname=$1",[name]);
      assert.equal(row.prosecdef,true);assert.equal(row.anon,false);assert.equal(row.client,false);assert.match(row.proconfig.join(','),/search_path=""/);
    }
  }finally{await db.close();}
});

test('durable iCal: isolated PostgreSQL integration scenarios',async t=>{
  const db=await localDatabase();
  const sync=async(events,n=0,provider='booking',hour)=>{
    const r=await db.query('select public.sync_external_calendar($1,$2::jsonb,$3::timestamptz) result',[provider,JSON.stringify(events),time(n,hour)]);
    return r.rows[0].result;
  };
  const rows=async(sql,params=[]) => (await db.query(sql,params)).rows;
  const rejected=async(fn,pattern)=>{await db.exec('savepoint expected_error');try{await assert.rejects(fn,pattern);}finally{await db.exec('rollback to expected_error; release expected_error');}};
  const baseline=async()=>db.query(`update public.calendar_sources set reconciliation_baseline_fingerprint=encode(sha256(convert_to(import_url,'UTF8')),'hex'),reconciliation_baseline_at=$1 where provider='booking'`,[time(-1)]);
  const scenario=async(name,fn)=>t.test(name,async()=>{await db.exec('begin');try{
    await db.exec(`update public.calendar_sources set import_url='https://calendar.example.test/feed',enabled=true where provider in('booking','airbnb');
      insert into auth.users(id) values('${owner}');insert into public.admin_profiles(user_id,role) values('${owner}','owner');`);
    await fn();
  }finally{await db.exec('rollback');}});
  try{
    await scenario('empty snapshot retains every row and never marks healthy',async()=>{
      await sync([event('A')]);const result=await sync([],1);
      assert.equal(result.suspicious,true);assert.equal((await rows("select status from calendar_blocks"))[0].status,'confirmed');
      assert.equal((await rows('select count(*)::int n from calendar_blocks'))[0].n,1);
    });
    await scenario('repeated absence never cancels a real customer reservation',async()=>{
      await baseline();await sync([event('REAL',day(10),day(11),'reservation'),event('T')]);
      for(let n=1;n<5;n++)assert.equal((await sync([event('T')],n)).suspicious,true);
      assert.equal((await rows("select status from reservations where ical_uid='REAL'"))[0].status,'confirmed');
      assert.equal((await rows("select consecutive_count from calendar_missing_observations where ical_uid='REAL'"))[0].consecutive_count,4);
      assert.equal((await rows("select status from calendar_blocks where ical_uid='REAL'"))[0].status,'confirmed');
    });
    await scenario('explicit cancellation is applied and recorded without deleting a reservation',async()=>{
      await sync([event('REAL',day(10),day(11),'reservation')]);
      await sync([event('REAL',day(10),day(11),'reservation',true),event('T')],1);
      assert.equal((await rows("select status from reservations where ical_uid='REAL'"))[0].status,'cancelled');
      assert.equal((await rows("select count(*)::int n from calendar_reconciliation_actions where action='explicit_provider_cancellation'"))[0].n,1);
    });
    await scenario('covered technical UID rotation retires the mirror without opening a single night',async()=>{
      await sync([event('OLD')]);const result=await sync([event('NEW')],1);
      assert.equal(result.suspicious,false);
      assert.deepEqual((await rows('select status from calendar_blocks order by ical_uid')).map(x=>x.status),['confirmed','cancelled']);
      const snap=(await rows('select public.public_availability_snapshot($1,$2) s',[day(30),day(32)]))[0].s;
      assert.ok(snap.ranges.some(r=>r.start===day(30)&&r.end===day(32)));
    });
    await scenario('same-day retries and midnight-adjacent downloads are not independent',async()=>{
      await baseline();await sync([event('OLD'),event('T',day(40),day(41))]);
      await sync([event('T',day(40),day(41))],1,'booking','23:55:00');
      await sync([event('T',day(40),day(41))],1,'booking','23:58:00');
      await sync([event('T',day(40),day(41))],2,'booking','00:05:00');
      assert.equal((await rows("select consecutive_count from calendar_missing_observations where ical_uid='OLD'"))[0].consecutive_count,1);
      assert.equal((await rows("select status from calendar_blocks where ical_uid='OLD'"))[0].status,'confirmed');
    });
    await scenario('three independent days after approved baseline release technical-only quarantine',async()=>{
      await baseline();await sync([event('OLD'),event('T',day(40),day(41))]);
      for(let n=1;n<=3;n++){
        const result=await sync([event('T',day(40),day(41))],n);
        assert.equal(result.suspicious,n<3);
      }
      assert.equal((await rows("select status from calendar_blocks where ical_uid='OLD'"))[0].status,'cancelled');
      assert.equal((await rows("select resolution from calendar_missing_observations where ical_uid='OLD'"))[0].resolution,'technical_superseded');
      assert.ok((await rows('select count(*)::int n from calendar_snapshot_observations'))[0].n>=4);
    });
    await scenario('unapproved baseline keeps a technical disappearance fail-closed',async()=>{
      await sync([event('OLD'),event('T',day(40),day(41))]);
      for(let n=1;n<=4;n++)await sync([event('T',day(40),day(41))],n);
      assert.equal((await rows("select status from calendar_blocks where ical_uid='OLD'"))[0].status,'confirmed');
    });
    await scenario('URL change and download error reset technical observation independence',async()=>{
      await baseline();await sync([event('OLD'),event('T',day(40),day(41))]);
      await sync([event('T',day(40),day(41))],1);
      await db.exec("update calendar_sources set status='error' where provider='booking'");
      await sync([event('T',day(40),day(41))],2);
      assert.equal((await rows("select consecutive_count from calendar_missing_observations where ical_uid='OLD'"))[0].consecutive_count,1);
      await db.exec("update calendar_sources set import_url='https://calendar.example.test/new' where provider='booking'");
      await sync([event('T',day(40),day(41))],3);
      assert.equal((await rows("select consecutive_count from calendar_missing_observations where ical_uid='OLD'"))[0].consecutive_count,1);
    });
    await scenario('expired history does not inflate suspicion or disappear from storage',async()=>{
      await sync([event('PAST',day(-40),day(-30),'reservation'),event('T')]);
      const result=await sync([event('T')],1);
      assert.equal(result.previousActive,1);assert.equal(result.missing,0);assert.equal(result.suspicious,false);
      assert.equal((await rows("select status from reservations where ical_uid='PAST'"))[0].status,'confirmed');
    });
    await scenario('same UID positive date changes are applied; legacy technical reservations remain for review',async()=>{
      await sync([event('REAL',day(10),day(11),'reservation')]);
      await sync([event('REAL',day(12),day(13),'reservation')],1);
      assert.equal((await rows("select check_in::text d from reservations where ical_uid='REAL'"))[0].d,day(12));
      await db.exec("update reservations set ical_identity_kind='legacy_unknown' where ical_uid='REAL'");
      const result=await sync([event('REAL',day(12),day(13),'block')],2);
      assert.equal(result.decision,'manual_customer_review_required');
      assert.equal((await rows("select status from reservations where ical_uid='REAL'"))[0].status,'confirmed');
    });
    await scenario('legacy long technical row requires matching dates, admin and documented evidence',async()=>{
      await sync([event('LEGACY',day(1),day(200),'reservation')]);
      await db.exec("update reservations set ical_identity_kind='legacy_unknown' where ical_uid='LEGACY'");
      await sync([event('LEGACY',day(1),day(2),'block')],1);
      const id=(await rows("select id from reservations where ical_uid='LEGACY'"))[0].id;
      await rejected(()=>db.query('select review_legacy_technical_reservation($1,$2,$3,$4,$5,$6)',[id,owner,day(1),day(200),'short','evidence']),/EVIDENCE_REQUIRED/);
      await db.query('select review_legacy_technical_reservation($1,$2,$3,$4,$5,$6)',[id,owner,day(1),day(200),'Local fixture only: owner verified this historical technical closure.','fixture-proof']);
      const retired=(await rows('select status,ical_identity_kind from reservations where id=$1',[id]))[0];
      assert.equal(retired.status,'cancelled');assert.equal(retired.ical_identity_kind,'retired_technical');
      // Reversible restoration of only changed fields; original row and action stay.
      await db.query(`update reservations r set status=(a.before_state->>'status')::public.reservation_status,
        sync_status=a.before_state->>'sync_status',ical_identity_kind=a.before_state->>'ical_identity_kind',
        updated_at=(a.before_state->>'updated_at')::timestamptz from calendar_reconciliation_actions a
        where r.id=$1 and a.object_id=r.id and a.action='reviewed_legacy_technical'`,[id]);
      assert.equal((await rows('select status from reservations where id=$1',[id]))[0].status,'confirmed');
      assert.equal((await rows('select count(*)::int n from reservations'))[0].n,1);
    });
    await scenario('baseline approval is private and rejects an unresolved missing customer',async()=>{
      await sync([event('REAL',day(10),day(11),'reservation'),event('T')]);
      await db.query('select sync_external_calendar($1,$2::jsonb,$3)', ['booking',JSON.stringify([event('T')]),new Date().toISOString()]);
      const id=(await rows('select id from calendar_snapshot_observations order by observed_at desc limit 1'))[0].id;
      await rejected(()=>db.query('select approve_calendar_reconciliation_baseline($1,$2,$3,$4)',['booking',owner,id,'Owner fixture checked the platform directly for every object.']),/BASELINE_UNRESOLVED/);
      await db.exec('savepoint role_test; set local role anon');
      await assert.rejects(()=>db.query('select sync_external_calendar($1,$2::jsonb)', ['booking','[]']),/permission denied/);
      await db.exec('rollback to role_test; release role_test');
      assert.equal((await rows("select prosecdef,proconfig from pg_proc where proname='sync_external_calendar'"))[0].prosecdef,true);
    });
    await scenario('duplicate concurrent sync calls are idempotent and stale results rejected',async()=>{
      await Promise.all([sync([event('T')]),sync([event('T')])]);
      assert.equal((await rows('select count(*)::int n from calendar_blocks'))[0].n,1);
      assert.equal((await rows('select count(*)::int n from calendar_snapshot_observations'))[0].n,1);
      await rejected(()=>sync([event('OLD')],-1),/STALE_SNAPSHOT/);
      await rejected(()=>sync([{...event('OTHER'),sourceFingerprint:'wrong-source'}],1),/SOURCE_CHANGED/);
      assert.equal((await rows('select count(*)::int n from calendar_blocks'))[0].n,1);
    });
    await scenario('cross-platform double booking remains a canonical unresolved conflict',async()=>{
      await sync([event('A',day(10),day(12),'reservation')]);
      const result=await sync([event('B',day(11),day(13),'reservation')],1,'airbnb');
      assert.equal(result.suspicious,true);assert.ok(result.conflicts>0);
      assert.equal((await rows("select count(*)::int n from calendar_conflicts where status='open'"))[0].n,1);
    });
    await scenario('changing a real customer UID does not merge or cancel the old identity',async()=>{
      await sync([event('OLD-CUSTOMER',day(10),day(12),'reservation')]);
      const result=await sync([event('NEW-CUSTOMER',day(10),day(12),'reservation')],1);
      assert.equal(result.decision,'manual_customer_review_required');
      assert.equal((await rows("select count(*)::int n from reservations where status='confirmed'"))[0].n,2);
    });
    await scenario('owner-verified retained customer resolves quarantine without freeing the booked nights',async()=>{
      await sync([event('CUSTOMER',day(10),day(12),'reservation'),event('T')]);
      await sync([event('T')],1);
      const id=(await rows("select id from reservations where ical_uid='CUSTOMER'"))[0].id;
      await db.query('select acknowledge_retained_calendar_customer($1,$2,$3,$4,$5,$6)',[id,owner,day(10),day(12),'Owner fixture verified the actual customer booking outside the rolling feed horizon.','FIXTURE-EXTRANET']);
      const result=await sync([event('T')],2);
      assert.equal(result.suspicious,false);assert.equal(result.protected,0);
      assert.equal((await rows('select status from reservations where id=$1',[id]))[0].status,'confirmed');
      const snapshot=(await rows('select public.public_availability_snapshot($1,$2) s',[day(10),day(12)]))[0].s;
      assert.ok(snapshot.ranges.some(r=>r.start===day(10)&&r.end===day(12)));
      await db.exec("update calendar_reconciliation_actions set created_at=now()-interval '8 days' where action='retain_missing_customer'");
      assert.equal((await rows('select calendar_customer_absence_acknowledged($1,$2,$3) yes',[id,day(10),day(12)]))[0].yes,false);
      await db.exec("update calendar_reconciliation_actions set created_at=now() where action='retain_missing_customer'");
      await db.query('update reservations set check_in=$2,check_out=$3,nights=2 where id=$1',[id,day(11),day(13)]);
      assert.equal((await rows('select calendar_customer_absence_acknowledged($1,$2,$3) yes',[id,day(11),day(13)]))[0].yes,false);
      await db.query('update reservations set check_in=$2,check_out=$3 where id=$1',[id,day(10),day(12)]);
      assert.equal((await rows('select calendar_customer_absence_acknowledged($1,$2,$3) yes',[id,day(10),day(12)]))[0].yes,true);
      await db.query("insert into calendar_reconciliation_actions(provider,object_id,action,before_state,evidence,admin_id) values('booking',$1,'revoke_customer_retention','{}','{\"reason\":\"Local restoration rehearsal\"}',$2)",[id,owner]);
      assert.equal((await rows('select calendar_customer_absence_acknowledged($1,$2,$3) yes',[id,day(10),day(12)]))[0].yes,false);
      assert.equal((await rows('select status from reservations where id=$1',[id]))[0].status,'confirmed');
    });
    await scenario('valid reviewed baseline is accepted only with owner evidence',async()=>{
      const payload=[event('T')];
      await db.query('select sync_external_calendar($1,$2::jsonb,$3)',['booking',JSON.stringify(payload),new Date().toISOString()]);
      const id=(await rows('select id from calendar_snapshot_observations limit 1'))[0].id;
      await db.query('select approve_calendar_reconciliation_baseline($1,$2,$3,$4)',['booking',owner,id,'Owner fixture verified the complete platform calendar and technical closure semantics.']);
      assert.ok((await rows("select reconciliation_baseline_at from calendar_sources where provider='booking'"))[0].reconciliation_baseline_at);
    });
    await scenario('an empty intervening snapshot restarts the independent technical observation sequence',async()=>{
      await baseline();await sync([event('OLD'),event('T',day(40),day(41))]);
      await sync([event('T',day(40),day(41))],1);
      await sync([event('T',day(40),day(41))],2);
      await sync([],3);
      await sync([event('T',day(40),day(41))],4);
      assert.equal((await rows("select consecutive_count from calendar_missing_observations where ical_uid='OLD'"))[0].consecutive_count,1);
      assert.equal((await rows("select status from calendar_blocks where ical_uid='OLD'"))[0].status,'confirmed');
    });
    await scenario('public SQL and administrator have identical blocking coverage',async()=>{
      await sync([event('REAL',day(10),day(12),'reservation'),event('TECH',day(30),day(32))]);
      await db.query("insert into blocked_dates(start_date,end_date,source,reason) values($1,$2,'manual','Fixture closure')",[day(20),day(21)]);
      const r=await rows('select * from reservations'),b=await rows('select * from calendar_blocks'),m=await rows('select * from blocked_dates');
      // PostgREST supplies ISO date strings; PGlite's raw date columns are Date objects.
      for(const row of [...r,...b,...m])for(const field of ['check_in','check_out','start_date','end_date'])if(row[field] instanceof Date)row[field]=row[field].toISOString().slice(0,10);
      const events=adminAvailabilityEvents(r,b,m,[],new Date());
      const snapshot=(await rows('select public.public_availability_snapshot($1,$2) s',[day(0),day(40)]))[0].s;
      for(let n=0;n<40;n++)assert.equal(events.some(e=>e.blocking&&e.start<=day(n)&&e.end>day(n)),snapshot.ranges.some(e=>e.start<=day(n)&&e.end>day(n)),day(n));
    });
    await scenario('sync between manual verification and checkout still blocks checkout; sync before confirmation blocks payment confirmation',async()=>{
      const input={p_reference:'LOCAL-RACE',p_check_in:day(10),p_check_out:day(12),p_first_name:'Test',p_last_name:'Fixture',p_email:'fixture@example.test',p_phone:'0000000000',p_guest_count:2,p_message:null,p_subtotal:10000,p_extras_total:0,p_taxes:0,p_total:10000,p_expires_at:new Date(Date.now()+3600000).toISOString(),p_options:[]};
      const request=(await rows("insert into reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut) values('Fixture','Test','fixture@example.test','0000000000',$1,$2,2,'{}',10000,'new') returning id",[day(10),day(12)]))[0].id;
      await db.query("select record_reservation_verification($1,$2,'manual','Local-only owner fixture: both external calendars verified.')",[request,owner]);
      await db.query("update reservation_requests set statut='accepted' where id=$1",[request]);
      // Interleaving 1: the source closes dates after owner verification.
      await sync([event('RACE',day(10),day(12))]);
      await rejected(()=>db.query('select create_approved_checkout_reservation($1,$2)',[request,input]),/DATES_UNAVAILABLE/);
      // Explicit cancellation is positive provider evidence, not absence.
      await sync([event('RACE',day(10),day(12),'block',true),event('OTHER',day(30),day(32))],1);
      const reservation=(await rows('select create_approved_checkout_reservation($1,$2) id',[request,input]))[0].id;
      await db.query("update reservation_requests set statut='pending_payment',reservation_id=$2 where id=$1",[request,reservation]);
      await db.query("update reservations set stripe_checkout_session='cs_test_local_race' where id=$1",[reservation]);
      // Interleaving 2: new external evidence arrives before payment confirmation.
      await sync([event('RACE',day(10),day(12))],2);
      await rejected(()=>db.query('select confirm_reservation($1,$2,$3)',[reservation,'cs_test_local_race','pi_local_fixture']),/DATES_UNAVAILABLE/);
      assert.equal((await rows('select status from reservations where id=$1',[reservation]))[0].status,'pending_payment');
      for(const name of ['sync_external_calendar','create_approved_checkout_reservation','confirm_reservation']){
        const source=(await rows('select prosrc from pg_proc where proname=$1',[name]))[0].prosrc;
        assert.match(source,/pg_advisory_xact_lock\(hashtext\('absolu_reservations'\)\)/);
      }
    });
  }finally{await db.close();}
});

test('admin/public availability membership and truthful sync labels',()=>{
  const block={id:'block',provider:'booking',ical_uid:'T',start_date:'2030-01-01',end_date:'2030-01-03',status:'confirmed',object_kind:'technical_block',reconciliation_state:'quarantined'};
  const events=adminAvailabilityEvents([], [block], [], [], new Date('2029-01-01'));
  assert.equal(events[0].blocking,true);assert.equal(events[0].source,'quarantine');
  assert.match(calendarHealthLabel({status:'ok',reconciliation_blocked:true}),/bloquée/);
  assert.equal(isHealthySync({status:'ok',suspicious:true,protected:1,conflicts:0}),false);
  assert.equal(isHealthySync({status:'ok',suspicious:false,protected:0,conflicts:0}),true);
});

test('HTTP and malformed feed failures cannot call the mutating reconciliation RPC',async()=>{
  const code=ts.transpileModule(readFileSync('lib/calendar/sync.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const deps={'server-only':{},'node:crypto':await import('node:crypto'),'node:net':await import('node:net'),'node:dns/promises':{lookup:async()=>[{address:'203.0.113.1'}]},'@/lib/supabase/admin':{createAdminClient:()=>({rpc:async name=>{assert.equal(name,'claim_calendar_fetch','Only a budget reservation is allowed before HTTP validation');return {data:{allowed:true,serverNow:new Date().toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()},error:null};}})},'@/lib/booking/ical':{parseIcal:()=>{throw Error('ICAL_EVENT_INVALID')}},'@/lib/calendar/sources':{},'@/lib/calendar/event-kind':{},'@/lib/calendar/health':{isHealthySync}};
  for(const response of [new Response('',{status:503}),new Response('not an ical'),new Response('BEGIN:VCALENDAR\nEND:VCALENDAR')]){
    const exports={};new Function('require','exports','fetch',code)(n=>{assert.ok(n in deps,n);return deps[n]},exports,async()=>response);
    await assert.rejects(()=>exports.downloadCalendar('https://calendar.example.test/feed','booking'),/ICAL_HTTP_503|ICAL_FORMAT_INVALID|ICAL_EVENT_INVALID/);
  }
});

test('slow stale download is discarded without overwriting newer source health',async()=>{
  let observedAt,downloadCompletedAt;
  const writes=[];
  const db={rpc:async(name,args)=>{if(name==='claim_calendar_fetch')return {data:{allowed:true,serverNow:new Date().toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()},error:null};observedAt=args.p_synced_at;return {error:{message:'ICAL_STALE_SNAPSHOT'},data:null};},from:table=>{assert.equal(table,'sync_logs','A stale reply must not update calendar_sources');return {insert:async row=>writes.push(row)};}};
  const deps={'server-only':{},'node:crypto':await import('node:crypto'),'node:net':await import('node:net'),'node:dns/promises':{lookup:async()=>[{address:'203.0.113.1'}]},'@/lib/supabase/admin':{createAdminClient:()=>db},'@/lib/booking/ical':{parseIcal:()=>[event('T')]},'@/lib/calendar/sources':{},'@/lib/calendar/event-kind':{classifyImportedCalendarEvent:()=> 'block'},'@/lib/calendar/health':{isHealthySync}};
  const exports={};
  const code=ts.transpileModule(readFileSync('lib/calendar/sync.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function('require','exports','fetch',code)(n=>{assert.ok(n in deps,n);return deps[n]},exports,async()=>{await new Promise(r=>setTimeout(r,10));downloadCompletedAt=Date.now();return new Response('BEGIN:VCALENDAR\nEND:VCALENDAR');});
  const result=await exports.syncExternalCalendar('booking','https://calendar.example.test/feed','cron');
  assert.equal(result.decision,'stale_snapshot_ignored');assert.equal(result.status,'skipped');
  assert.ok(Date.parse(observedAt)<downloadCompletedAt);
  assert.equal(writes.length,1);assert.equal(writes[0].status,'skipped');
});
