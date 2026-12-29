import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
function load(path,deps={},fetch=()=>assert.fail('Network forbidden')) {
 const exports={};const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 new Function('require','exports','fetch',code)(name=>{assert.ok(name in deps,name);return deps[name];},exports,fetch);return exports;
}
const presentation=load('lib/calendar/sync-presentation.ts');
test('quota deferrals remain explicit non-failures while protected and failed results stay distinct',()=>{
 assert.equal(presentation.individualSyncHttpStatus({status:'skipped',decision:'daily_fetch_limit'}),200);
 assert.equal(presentation.individualSyncHttpStatus({status:'ok',decision:'manual_customer_review_required',suspicious:true,protected:115}),207);
 assert.equal(presentation.individualSyncHttpStatus({status:'failed',decision:'download_or_validation_failed_protected'}),502);
 assert.match(presentation.skippedSyncMessage('daily_fetch_limit'),/aucun téléchargement/);
 assert.doesNotMatch(presentation.skippedSyncMessage('daily_fetch_limit'),/obsolète/);
});
test('budget metadata performs a read only and distinguishes absent allowance from unavailable state',async()=>{
 for(const [data,error,used] of [[{attempts:2},null,2],[null,null,0],[null,{code:'READ_FAILED'},null]]){
  const filters=[];const chain={select:v=>{assert.equal(v,'attempts');return chain;},eq:(k,v)=>{filters.push([k,v]);return chain;},maybeSingle:async()=>({data,error})};
  const quota=load('lib/calendar/quota.ts',{'server-only':{},'@/lib/supabase/admin':{createAdminClient:()=>({from:t=>{assert.equal(t,'calendar_fetch_budget');return chain;}})}});
  const q=await quota.readCalendarQuota('booking');assert.equal(q.used,used);assert.equal(q.limit,2);assert.equal(q.utcDay,new Date().toISOString().slice(0,10));assert.match(q.resetsAt,/T00:00:00.000Z$/);assert.equal(Date.parse(q.resetsAt)-Date.parse(q.utcDay),86400000);assert.equal(filters[0][1],'booking');
 }
});
async function syncLoader(logError=null){
 const rows=[],tables=[];let claims=0;
 const db={rpc:async name=>{assert.equal(name,'claim_calendar_fetch');claims++;return{data:{allowed:false},error:null};},from:name=>{tables.push(name);assert.equal(name,'sync_logs');return{insert:async row=>{rows.push(row);return{error:logError};}};}};
 const code=load('lib/calendar/sync.ts',{'server-only':{},'node:crypto':await import('node:crypto'),'node:net':await import('node:net'),'node:dns/promises':{lookup:()=>assert.fail('No DNS after denied allowance')},'@/lib/supabase/admin':{createAdminClient:()=>db},'@/lib/booking/ical':{},'@/lib/calendar/sources':{},'@/lib/calendar/event-kind':{},'@/lib/calendar/health':{}});
 return{code,rows,tables,claims:()=>claims};
}
test('ignored cron attempt creates one durable log without DNS, download or source-health mutation',async()=>{
 const x=await syncLoader();const r=await x.code.syncExternalCalendar('booking','https://fixture.invalid/private','cron');
 assert.equal(r.status,'skipped');assert.equal(r.decision,'daily_fetch_limit');assert.equal(x.claims(),1);assert.deepEqual(x.tables,['sync_logs']);assert.equal(x.rows.length,1);assert.equal(x.rows[0].sync_trigger,'cron');assert.equal(x.rows[0].downloaded_count,0);assert.equal(x.rows[0].error_code,'ICAL_DAILY_FETCH_LIMIT');assert.equal('url_fingerprint' in x.rows[0],false);
});
test('ignored test attempts are also logged and never reported valid',async()=>{
 const x=await syncLoader();const r=await x.code.testCalendar('airbnb','https://fixture.invalid/private');assert.equal(r.status,'skipped');assert.equal(r.valid,undefined);assert.equal(x.rows.length,1);assert.equal(x.rows[0].provider,'airbnb');
});
test('journal failure is surfaced without rewriting quarantines or claiming success',async()=>{
 const x=await syncLoader({code:'DENIED'});await assert.rejects(x.code.syncExternalCalendar('booking','https://fixture.invalid/private','cron'),/ICAL_ATTEMPT_LOG_FAILED/);assert.deepEqual(x.tables,['sync_logs']);
});
test('individual endpoint preserves auth, deferral decision and current quota',async()=>{
 for(const allowed of [false,true]){
  let syncs=0,quotaReads=0;
  const route=load('app/api/ical/import/route.ts',{'zod':await import('zod'),'@/lib/admin/api-auth':{isAdminRequest:async()=>allowed},'@/lib/supabase/admin':{createAdminClient:()=>({from:t=>{assert.equal(t,'calendar_sources');return{upsert:async()=>({error:null})};}})},'@/lib/calendar/sync':{validateCalendarUrl:u=>u,syncExternalCalendar:async()=>{syncs++;return{status:'skipped',decision:'daily_fetch_limit',source:'booking'};}},'@/lib/calendar/quota':{readCalendarQuota:async()=>{quotaReads++;return{used:2,limit:2,utcDay:'2026-12-28',resetsAt:'2026-12-29T00:00:00.000Z'};}},'@/lib/calendar/sync-presentation':presentation});
  const r=await route.POST(new Request('https://fixture.invalid/api/ical/import',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider:'booking',url:'https://fixture.invalid/private',action:'sync'})}));
  assert.equal(r.status,allowed?200:401);assert.equal(syncs,allowed?1:0);assert.equal(quotaReads,allowed?1:0);
  if(allowed){const b=await r.json();assert.equal(b.decision,'daily_fetch_limit');assert.equal(b.quota.used,2);assert.equal(r.headers.get('cache-control'),'private, no-store');}
 }
});
