// Real PostgreSQL via independent psql backends. No dotenv, URLs, network,
// application server, external calendar, SMTP or Stripe connection is used.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {readFileSync,readdirSync,writeFileSync,mkdirSync} from 'node:fs';
import {randomUUID,createHash} from 'node:crypto';

const out='reports/ical/postgres';
mkdirSync(out,{recursive:true});
const suffix=randomUUID().slice(0,8);
const keepRunning=process.argv.includes('--keep-running');
const container=`love-room-ical-final-${suffix}`;
const database='ical_validation',restoreDatabase='ical_restore';
const image='public.ecr.aws/supabase/postgres:17.6.1.171';
const q=value=>`'${String(value).replaceAll("'","''")}'`;
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',windowsHide:true,maxBuffer:16000000,stdio:['pipe','pipe','pipe']});
const psql=(db,sql)=>docker(['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-h','/tmp','-U','postgres','-d',db],sql);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const report={createdAt:new Date().toISOString(),container,image,network:'none',publishedPorts:[],tests:[],sessions:[],limitations:['Auth/storage schemas are local platform shells, not a restored production Supabase installation. All data are synthetic.']};
const sessions=[];

class Session {
  constructor(name,db=database){
    this.name=`ical-${suffix}-${name}`;this.stdout='';this.stderr='';this.queue=Promise.resolve();
    this.child=spawn('docker',['exec','-i','-e',`PGAPPNAME=${this.name}`,container,'psql','-X','-qAt','-v','ON_ERROR_STOP=0','-v','VERBOSITY=verbose','-h','/tmp','-U','postgres','-d',db],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    this.child.stdout.on('data',data=>{this.stdout+=data.toString();});
    this.child.stderr.on('data',data=>{this.stderr+=data.toString();});
    this.child.on('error',error=>{this.error=error;});
    this.child.on('exit',code=>{this.exited=code??0;});
    sessions.push(this);
  }
  query(sql,{allowError=false}={}){
    const task=this.queue.then(async()=>{
      const marker=`END_${randomUUID().replaceAll('-','')}`;
      const start=this.stdout.length,errStart=this.stderr.length;
      this.child.stdin.write(`${sql}\n\\echo ${marker} :SQLSTATE\n`);
      const deadline=Date.now()+15000;let match;
      while(!(match=this.stdout.slice(start).match(new RegExp(`${marker}\\s+(\\w{5})`)))){
        if(this.error)throw this.error;
        if(this.exited!==undefined)throw Error(`psql exited: ${this.name}: ${this.stderr.slice(errStart)}`);
        if(Date.now()>deadline)throw Error(`psql command deadline: ${this.name}`);
        await sleep(10);
      }
      const stdout=this.stdout.slice(start,this.stdout.indexOf(marker,start)).trim();
      const result={state:match[1],stdout,stderr:this.stderr.slice(errStart)};
      if(result.state!=='00000'&&!allowError)throw Object.assign(Error(`SQLSTATE ${result.state}: ${result.stderr}`),{sqlState:result.state});
      return result;
    });
    this.queue=task.catch(()=>{});return task;
  }
  async init(){
    await this.query("set statement_timeout='10s'; set lock_timeout='6s';");
    this.pid=Number((await this.query('select pg_backend_pid();')).stdout);
    report.sessions.push({name:this.name,pid:this.pid});return this;
  }
  async close(){this.child.stdin.end();for(let n=0;n<100&&this.exited===undefined;n++)await sleep(10);}
}

const imageId=docker(['image','inspect','--format','{{.Id}}',image]).trim();
report.imageId=imageId;
docker(['run','--name',container,'--network','none','--label','love-room.task=ical-final-validation','--shm-size','256m','--user','postgres','--entrypoint','sh','-d',imageId,'-ec',
  'if [ ! -s /tmp/ical-postgres-data/PG_VERSION ]; then initdb -D /tmp/ical-postgres-data -A trust --username=postgres >/tmp/ical-init.log 2>&1; fi; exec postgres -D /tmp/ical-postgres-data -c listen_addresses= -c unix_socket_directories=/tmp -c log_lock_waits=on -c deadlock_timeout=100ms -c max_connections=30']);
writeFileSync(`${out}/instance.json`,JSON.stringify({container,image,imageId,database,restoreDatabase,network:'none'},null,2));
let ready=false;
for(let n=0;n<100;n++){
  try{docker(['exec',container,'pg_isready','-h','/tmp','-U','postgres']);ready=true;break;}catch{await sleep(150);}
}
if(!ready)throw Error(`Local PostgreSQL did not start: ${docker(['logs',container])}`);
docker(['exec',container,'createdb','-h','/tmp','-U','postgres',database]);

try{
  psql(database,`create role anon nologin;create role authenticated nologin;create role service_role nologin bypassrls;
    create schema auth;create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid,bucket_id text);create extension if not exists pgcrypto;`);
  const files=readdirSync('supabase/migrations').filter(f=>f.endsWith('.sql')).sort();
  for(const file of files){
    if(file.startsWith('202612260050')){
      // Synthetic controls: migration alone must preserve these existing rows.
      psql(database,`insert into public.reservations(id,reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider,ical_uid,sync_status)
        values('10000000-0000-4000-8000-000000000001','SYNTHETIC-BOOKING-CONTROL','2040-12-21','2041-09-17',270,'Fixture','Only','fixture@example.test','0000000000',2,0,0,0,0,'eur','paid','confirmed','booking','booking','synthetic-booking-control','synced'),
        ('20000000-0000-4000-8000-000000000002','SYNTHETIC-AIRBNB-CONTROL','2041-02-13','2041-02-14',1,'Fixture','Only','fixture@example.test','0000000000',2,0,0,0,0,'eur','paid','confirmed','airbnb','airbnb','synthetic-airbnb-control','synced');
        insert into public.calendar_blocks(provider,ical_uid,start_date,end_date,summary,status,object_kind)
        values('booking','synthetic-booking-control','2040-12-21','2040-12-28','CLOSED - Not available','confirmed','technical_block'),
        ('airbnb','synthetic-airbnb-control','2041-02-13','2041-02-14','Reserved','confirmed','reservation');`);
      report.beforeMigration=psql(database,"select public.public_availability_snapshot('2040-12-26','2041-12-26')->'ranges';").trim();
      docker(['exec',container,'pg_dump','-h','/tmp','-U','postgres','-d',database,'--format=custom','--file=/tmp/ical-premigration.dump']);
    }
    psql(database,readFileSync(`supabase/migrations/${file}`,'utf8'));
  }
  report.migrations=files;report.postgresqlVersion=psql(database,'select version();').trim();
  report.extensions=psql(database,"select json_agg(json_build_object('name',extname,'version',extversion) order by extname) from pg_extension;").trim();
  assert.equal(psql(database,"select public.public_availability_snapshot('2040-12-26','2041-12-26')->'ranges';").trim(),report.beforeMigration);
  report.tests.push({name:'migration alone preserves all occupied control nights',passed:true});
  const a=await new Session('a').init(),b=await new Session('b').init(),monitor=await new Session('monitor').init();
  assert.notEqual(a.pid,b.pid);assert.notEqual(monitor.pid,a.pid);
  const scalar=async(sql,session=monitor)=>(await session.query(sql)).stdout;
  const json=async(sql,session=monitor)=>JSON.parse(await scalar(sql,session));
  const owner='11111111-1111-4111-8111-111111111111';
  await monitor.query(`insert into auth.users(id) values(${q(owner)});insert into public.admin_profiles(user_id,role) values(${q(owner)},'owner');
    update public.calendar_sources set import_url='https://fixture.invalid/feed',enabled=true where provider in('booking','airbnb');`);
  let serial=0;
  const period=()=>{const n=++serial;return {start:`2035-${String(n).padStart(2,'0')}-10`,end:`2035-${String(n).padStart(2,'0')}-12`};};
  const event=(uid,p,kind='block')=>({uid,...p,kind,summary:kind==='block'?'Not available':'Reserved',cancelled:false,reference:`FIX-${uid}`,email:'fixture@example.test'});
  const sync=(events,provider='booking',at=new Date().toISOString())=>`select public.sync_external_calendar(${q(provider)},${q(JSON.stringify(events))}::jsonb,${q(at)}::timestamptz);`;
  const input=(ref,p)=>({p_reference:ref,p_check_in:p.start,p_check_out:p.end,p_first_name:'Fixture',p_last_name:'Only',p_email:'fixture@example.test',p_phone:'0000000000',p_guest_count:2,p_message:null,p_subtotal:10000,p_extras_total:0,p_taxes:0,p_total:10000,p_expires_at:new Date(Date.now()+3600000).toISOString(),p_options:[]});
  const approved=async(ref,p,verify=true)=>{
    const id=await scalar(`insert into public.reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut)
      values('Fixture','Only','fixture@example.test','0000000000',${q(p.start)},${q(p.end)},2,'{}',10000,'new') returning id;`);
    if(verify)await monitor.query(`select public.record_reservation_verification(${q(id)},${q(owner)},'manual','Local synthetic fixture: owner verified both platform calendars.');update public.reservation_requests set statut='accepted' where id=${q(id)};`);
    return {id,input:input(ref,p)};
  };
  const checkout=r=>`select public.create_approved_checkout_reservation(${q(r.id)},${q(JSON.stringify(r.input))}::jsonb);`;
  const pending=async(ref,p)=>{
    const r=await approved(ref,p);const id=await scalar(checkout(r));
    await monitor.query(`update public.reservation_requests set statut='pending_payment',reservation_id=${q(id)} where id=${q(r.id)};
      update public.reservations set stripe_checkout_session=${q(`cs_test_${ref}`)} where id=${q(id)};`);
    return {...r,reservation:id,session:`cs_test_${ref}`};
  };
  const confirm=r=>`select public.confirm_reservation(${q(r.reservation)},${q(r.session)},${q(`pi_test_${r.id}`)});`;
  const waits=[];
  async function blocked(session,blocker){
    for(let n=0;n<150;n++){
      const state=await json(`select json_build_object('wait',wait_event_type,'blockers',pg_blocking_pids(pid)) from pg_stat_activity where pid=${session.pid};`);
      if(state?.wait==='Lock'&&state.blockers.includes(blocker.pid)){waits.push({pid:session.pid,blockedBy:blocker.pid});return;}
      await sleep(20);
    }
    throw Error(`Expected actual lock wait ${session.pid} behind ${blocker.pid}`);
  }
  async function check(name,fn){
    const started=Date.now();try{await fn();report.tests.push({name,passed:true,durationMs:Date.now()-started});console.log(`PASS ${name}`);}
    catch(error){report.tests.push({name,passed:false,error:error.message});throw error;}
  }
  async function errorAfterCommit(promise,pattern){const result=await promise;assert.equal(result.state,'P0001',result.stderr);assert.match(result.stderr,pattern);}

  await check('synchronization vs synchronization: provider lock and idempotence',async()=>{
    const p=period(),events=[event('SYNC-SAME',p)];
    await a.query(`begin;${sync(events)}`);const other=b.query(sync(events));await blocked(b,a);
    await a.query('commit;');await other;
    assert.equal(await scalar("select count(*) from public.calendar_blocks where ical_uid='SYNC-SAME';"),'1');
    assert.equal(await scalar("select count(*) from public.calendar_snapshot_observations where provider='booking';"),'1');
  });
  await check('cross-provider synchronization: shared availability lock, no deadlock',async()=>{
    const p=period();await a.query(`begin;${sync([event('CROSS-BOOK',p)],'booking')}`);
    const other=b.query(sync([event('CROSS-AIR',p)],'airbnb'));await blocked(b,a);await a.query('commit;');await other;
  });
  await check('synchronization vs administrator verification and checkout',async()=>{
    const p=period();const r=await approved('ADMIN-RACE',p,false);
    await a.query(`begin;${sync([event('ADMIN-BLOCK',p)])}`);
    // Recording manual evidence alone need not wait for global availability;
    // creating the payment hold MUST recheck after the transaction lock.
    await b.query(`select public.record_reservation_verification(${q(r.id)},${q(owner)},'manual','Local owner fixture rechecked the calendar before checkout.');`);
    await monitor.query(`update public.reservation_requests set statut='accepted' where id=${q(r.id)};`);
    const other=b.query(checkout(r),{allowError:true});await blocked(b,a);await a.query('commit;');await errorAfterCommit(other,/DATES_UNAVAILABLE/);
    assert.equal(await scalar("select count(*) from public.reservations where reference='ADMIN-RACE';"),'0');
  });
  await check('synchronization vs payment confirmation: no false paid status or outbox',async()=>{
    const p=period(),r=await pending('PAY-RACE',p);
    await a.query(`begin;${sync([event('PAY-BLOCK',p)])}`);
    const other=b.query(confirm(r),{allowError:true});await blocked(b,a);await a.query('commit;');await errorAfterCommit(other,/DATES_UNAVAILABLE/);
    assert.equal(await scalar(`select status::text from public.reservations where id=${q(r.reservation)};`),'pending_payment');
    assert.equal(await scalar(`select count(*) from public.reservation_communications where reservation_id=${q(r.reservation)} and type='confirmation';`),'0');
  });
  await check('payment commits before external evidence: preserve evidence and canonical conflict',async()=>{
    const p=period(),r=await pending('PAY-FIRST',p);
    await a.query(`begin;${confirm(r)}`);const other=b.query(sync([event('LATE-REAL',p,'reservation')],'airbnb'));await blocked(b,a);
    await a.query('commit;');await other;
    assert.equal(await scalar(`select status::text from public.reservations where id=${q(r.reservation)};`),'confirmed');
    assert.equal(await scalar(`select count(*) from public.calendar_conflicts where (primary_reservation_id=${q(r.reservation)} or conflicting_reservation_id=${q(r.reservation)}) and status='open';`),'1');
    assert.equal(await scalar(`select public.confirm_reservation(${q(r.reservation)},${q(r.session)},'pi_test_repeat');`),'f');
    assert.equal(await scalar(`select count(*) from public.reservation_communications where reservation_id=${q(r.reservation)} and type='confirmation';`),'1');
  });
  await check('two independent checkouts: exactly one reservation wins',async()=>{
    const p=period(),one=await approved('DOUBLE-ONE',p),two=await approved('DOUBLE-TWO',p);
    await a.query(`begin;${checkout(one)}`);const other=b.query(checkout(two),{allowError:true});await blocked(b,a);
    await a.query('commit;');await errorAfterCommit(other,/DATES_UNAVAILABLE/);
    assert.equal(await scalar("select count(*) from public.reservations where reference in('DOUBLE-ONE','DOUBLE-TWO');"),'1');
  });
  await check('legacy reconciliation vs creation: commit makes only the authorized range available',async()=>{
    const p=period(),uid='REVIEW-TWIN';await monitor.query(sync([event(uid,p,'reservation')]));
    await monitor.query(`update public.reservations set ical_identity_kind='legacy_unknown' where ical_uid=${q(uid)};
      update public.calendar_blocks set end_date=start_date+1,object_kind='technical_block',summary='Not available' where ical_uid=${q(uid)};`);
    const id=await scalar(`select id from public.reservations where ical_uid=${q(uid)};`);
    const open={start:p.end,end:new Date(Date.parse(p.end)+86400000).toISOString().slice(0,10)};
    // Extend only the synthetic legacy reservation to cover the proposed stay.
    await monitor.query(`update public.reservations set check_out=${q(open.end)},nights=${q(open.end)}::date-check_in where id=${q(id)};`);
    const request=await approved('AFTER-REVIEW',open);
    await a.query(`begin;select public.review_legacy_technical_reservation(${q(id)},${q(owner)},${q(p.start)},${q(open.end)},'Synthetic owner proof confirms this isolated legacy technical fixture.','FIXTURE-ONLY');`);
    const other=b.query(checkout(request));await blocked(b,a);await a.query('commit;');await other;
    const snapshot=await json(`select public.public_availability_snapshot(${q(p.start)},${q(open.end)});`);
    assert.ok(snapshot.ranges.some(r=>r.start===open.start&&r.end===open.end));
    const gap=new Date(Date.parse(p.start)+86400000).toISOString().slice(0,10);
    assert.equal(snapshot.ranges.some(r=>r.start<=gap&&gap<r.end),false,'The authorized synthetic regularization releases exactly the uncovered gap.');
  });
  await check('legacy reconciliation rollback vs creation: no availability released',async()=>{
    const p=period(),uid='REVIEW-ROLLBACK';await monitor.query(sync([event(uid,p,'reservation')]));
    await monitor.query(`update public.reservations set ical_identity_kind='legacy_unknown' where ical_uid=${q(uid)};
      update public.calendar_blocks set end_date=start_date+1,object_kind='technical_block' where ical_uid=${q(uid)};`);
    const id=await scalar(`select id from public.reservations where ical_uid=${q(uid)};`),r=await approved('REVIEW-ROLLBACK-CHECKOUT',{start:new Date(Date.parse(p.start)+86400000).toISOString().slice(0,10),end:p.end});
    await a.query(`begin;select public.review_legacy_technical_reservation(${q(id)},${q(owner)},${q(p.start)},${q(p.end)},'Synthetic owner proof confirms this isolated legacy technical fixture.','FIXTURE-ONLY');`);
    const other=b.query(checkout(r),{allowError:true});await blocked(b,a);await a.query('rollback;');await errorAfterCommit(other,/DATES_UNAVAILABLE/);
    assert.equal(await scalar(`select status::text from public.reservations where id=${q(id)};`),'confirmed');
    assert.equal(await scalar(`select count(*) from public.calendar_reconciliation_actions where object_id=${q(id)} and action='reviewed_legacy_technical';`),'0');
  });
  await check('rollback on a late database error is atomic',async()=>{
    const p=period();
    await monitor.query(`create function public.fixture_abort_calendar() returns trigger language plpgsql as $$begin if new.ical_uid='ROLLBACK-FAIL' then raise exception 'FIXTURE_LATE_FAILURE';end if;return new;end$$;
      create trigger fixture_abort_calendar before insert on public.calendar_blocks for each row execute function public.fixture_abort_calendar();`);
    const result=await b.query(sync([event('ROLLBACK-FIRST',p),event('ROLLBACK-FAIL',p)]),{allowError:true});
    assert.equal(result.state,'P0001');assert.match(result.stderr,/FIXTURE_LATE_FAILURE/);
    assert.equal(await scalar("select count(*) from public.calendar_blocks where ical_uid in('ROLLBACK-FIRST','ROLLBACK-FAIL');"),'0');
    // Keep this test-only trigger/function as evidence; no DROP or row DELETE.
  });
  await check('repeated opposite-provider contention has no deadlock',async()=>{
    const p={start:'2037-01-01',end:'2037-01-02'};
    for(let n=0;n<5;n++){
      const first=n%2?'airbnb':'booking',second=first==='booking'?'airbnb':'booking';
      await a.query(`begin;${sync([event(`LOCK-A-${n}`,p)],first)}`);
      const other=b.query(sync([event(`LOCK-B-${n}`,p)],second));await blocked(b,a);await a.query('commit;');await other;
    }
    await monitor.query('select pg_stat_clear_snapshot();');
    report.deadlocks=Number(await scalar(`select deadlocks from pg_stat_database where datname=${q(database)};`));
    assert.equal(report.deadlocks,0);
  });
  report.observedLockWaits=waits;
  assert.equal(await scalar("select status::text from public.reservations where id='20000000-0000-4000-8000-000000000002';"),'confirmed');
  assert.equal(await scalar("select status::text from public.reservations where id='10000000-0000-4000-8000-000000000001';"),'confirmed');

  await check('prepared deployment plan: refusal without authorization, atomic local migration and history tracking',async()=>{
    const plan='reports/ical/production-plan/apply-migration-only.sql';
    const rehearsal='ical_release_rehearsal';
    docker(['exec',container,'createdb','-h','/tmp','-U','postgres',rehearsal]);
    docker(['exec',container,'pg_restore','-h','/tmp','-U','postgres','--exit-on-error',`--dbname=${rehearsal}`,'/tmp/ical-premigration.dump']);
    psql(rehearsal,"create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key,name text,statements text[]);insert into supabase_migrations.schema_migrations values('202612070049','fixture_previous',array['Local metadata only']);");
    docker(['cp',plan,`${container}:/tmp/ical-prepared-release.sql`]);
    let refused=false;
    try{docker(['exec',container,'psql','-X','-qAt','-h','/tmp','-U','postgres','-d',rehearsal,'--file=/tmp/ical-prepared-release.sql']);}catch{refused=true;}
    assert.equal(refused,true);
    docker(['exec',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-v','migration_authorized=AUTHORIZE_202612260050_ONLY','-h','/tmp','-U','postgres','-d',rehearsal,'--file=/tmp/ical-prepared-release.sql']);
    assert.equal(psql(rehearsal,"select count(*) from supabase_migrations.schema_migrations where version='202612260050';").trim(),'1');
    assert.equal(psql(rehearsal,"select public.public_availability_snapshot('2040-12-26','2041-12-26')->'ranges';").trim(),report.beforeMigration);
    let duplicateRefused=false;
    try{docker(['exec',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-v','migration_authorized=AUTHORIZE_202612260050_ONLY','-h','/tmp','-U','postgres','-d',rehearsal,'--file=/tmp/ical-prepared-release.sql']);}catch{duplicateRefused=true;}
    assert.equal(duplicateRefused,true);
    report.preparedRelease={localDatabase:rehearsal,noStatusChange:true,noNightReleased:true,missingAuthorizationRefused:true,repeatRefused:true};
  });

  await check('pg_dump / pg_restore into a new isolated database preserves schema, data, functions and ACL',async()=>{
    await monitor.query("insert into public.sync_logs(source,status,events_count,sync_trigger,reconciliation_decision) values('booking','success',2,'cron','synthetic_backup_fixture');");
    docker(['exec',container,'pg_dump','-h','/tmp','-U','postgres','-d',database,'--format=custom','--file=/tmp/ical-local.dump']);
    docker(['exec',container,'createdb','-h','/tmp','-U','postgres',restoreDatabase]);
    docker(['exec',container,'pg_restore','-h','/tmp','-U','postgres','--exit-on-error',`--dbname=${restoreDatabase}`,'/tmp/ical-local.dump']);
    const rowsSql="select json_agg(json_build_object('table',tablename,'count',(xpath('/row/n/text()',query_to_xml(format('select count(*) as n from %I.%I',schemaname,tablename),false,true,'')))[1]::text) order by schemaname,tablename) from pg_tables where schemaname in('public','auth','storage');";
    const before=psql(database,rowsSql).trim(),after=psql(restoreDatabase,rowsSql).trim();assert.deepEqual(JSON.parse(after),JSON.parse(before));
    const hashTables=['reservations','calendar_blocks','blocked_dates','calendar_missing_observations','sync_logs','calendar_sources','calendar_conflicts','calendar_snapshot_observations','calendar_reconciliation_actions','reservation_requests'];
    report.restoration={sourceDatabase:database,targetDatabase:restoreDatabase,tables:JSON.parse(before),hashes:{}};
    for(const table of hashTables){
      const sql=`select coalesce(jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text),'[]')::text from public.${table} t;`;
      const initial=psql(database,sql),restored=psql(restoreDatabase,sql);
      assert.equal(restored,initial,table);report.restoration.hashes[table]=createHash('sha256').update(initial).digest('hex');
    }
    const definitions="select coalesce(jsonb_agg(jsonb_build_object('schema',n.nspname,'name',p.proname,'args',pg_get_function_identity_arguments(p.oid),'definition',pg_get_functiondef(p.oid),'acl',p.proacl::text,'owner',pg_get_userbyid(p.proowner)) order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid)),'[]') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in('public','auth') and p.prokind='f';";
    assert.equal(psql(restoreDatabase,definitions),psql(database,definitions),'function definitions, owner and ACL');
    const aclSql="select jsonb_agg(jsonb_build_object('schema',n.nspname,'table',c.relname,'acl',c.relacl::text,'rls',c.relrowsecurity,'owner',pg_get_userbyid(c.relowner)) order by n.nspname,c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where c.relkind='r' and n.nspname in('public','auth','storage');";
    assert.equal(psql(restoreDatabase,aclSql),psql(database,aclSql),'table ACL, RLS and owner');
    const policySql="select coalesce(jsonb_agg(to_jsonb(p) order by schemaname,tablename,policyname),'[]') from pg_policies p where schemaname in('public','auth','storage');";
    assert.equal(psql(restoreDatabase,policySql),psql(database,policySql),'RLS policies');
    report.restoration.backupList=docker(['exec',container,'pg_restore','--list','/tmp/ical-local.dump']).split('\n').filter(line=>/SCHEMA|FUNCTION|ACL|TABLE DATA/.test(line)).length;
    docker(['cp',`${container}:/tmp/ical-local.dump`,`${out}/fixture-backup.dump`]);
    report.restoration.archiveSha256=createHash('sha256').update(readFileSync(`${out}/fixture-backup.dump`)).digest('hex');
    report.restoration.passed=true;
  });
  report.passed=true;
}catch(error){report.passed=false;report.error=error.message;process.exitCode=1;console.error(error.message);}
finally{
  for(const session of sessions)await session.close();
  writeFileSync(`${out}/multisession-results.json`,JSON.stringify(report,null,2));
  // Keep the instance/data. Stop only our explicitly labeled container; never
  // remove containers, volumes, databases, user rows or any production resource.
  if(!keepRunning)docker(['stop',container]);
  console.log(JSON.stringify({passed:report.passed,tests:report.tests.length,container,retained:true}));
}
