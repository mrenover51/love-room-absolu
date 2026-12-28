import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {localDatabase} from './postgres-fixture.mjs';
const code=ts.transpileModule(readFileSync('lib/calendar/sync.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const lease=()=>({allowed:true,serverNow:new Date().toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()});
async function loader(rpc,network){
 const exports={};const deps={'server-only':{},'node:crypto':await import('node:crypto'),'node:net':await import('node:net'),
 'node:dns/promises':{lookup:async()=>[{address:'203.0.113.1'}]},'@/lib/supabase/admin':{createAdminClient:()=>({rpc,from:name=>{assert.equal(name,'sync_logs','No source health write expected');return{insert:async row=>{assert.equal(row.status,'skipped');assert.equal(row.downloaded_count,0);return{error:null};}};}})},
 '@/lib/booking/ical':{parseIcal:()=>[]},'@/lib/calendar/sources':{},'@/lib/calendar/event-kind':{},'@/lib/calendar/health':{isHealthySync:()=>false}};
 new Function('require','exports','fetch',code)(name=>{assert.ok(name in deps,name);return deps[name];},exports,network);return exports;
}
test('shared SQL quota is per provider and server UTC day; changing URL never resets it; clients cannot mutate it',async()=>{
 const db=await localDatabase();try{
  const claim=async(p,u='a')=>(await db.query('select public.claim_calendar_fetch($1,$2) result',[p,u.repeat(64)])).rows[0].result;
  assert.equal((await claim('booking')).allowed,true);assert.equal((await claim('booking','b')).allowed,true);
  assert.equal((await claim('booking','c')).allowed,false);assert.equal((await claim('airbnb')).allowed,true);
  assert.equal((await db.query("select attempts from calendar_fetch_budget where provider='booking'")).rows[0].attempts,2);
  await db.exec("set timezone='Pacific/Kiritimati'");assert.equal((await claim('booking')).allowed,false);
  for(const role of ['anon','authenticated']){
   const r=(await db.query("select has_function_privilege($1,'public.claim_calendar_fetch(text,text)','execute') exec,has_table_privilege($1,'public.calendar_fetch_budget','insert,update,delete') mutate",[role])).rows[0];
   assert.equal(r.exec,false);assert.equal(r.mutate,false);
  }
  const r=(await db.query("select prosecdef,proconfig from pg_proc where proname='claim_calendar_fetch'")).rows[0];
  assert.equal(r.prosecdef,true);assert.match(r.proconfig.join(','),/search_path=""/);
  assert.equal((await db.query("select count(*)::int n from calendar_reconciliation_actions")).rows[0].n,0,'Migration adds no business decision');
 }finally{await db.close();}
});
test('separate application instances share SQL authorization; third fetch and URL rotation do not reach network',async()=>{
 let claims=0,fetches=0;
 const rpc=async name=>{assert.equal(name,'claim_calendar_fetch');return {data:++claims<=2?lease():{allowed:false},error:null};};
 const network=async()=>{fetches++;return new Response('BEGIN:VCALENDAR\nEND:VCALENDAR');};
 const a=await loader(rpc,network),b=await loader(rpc,network),c=await loader(rpc,network);
 await a.downloadCalendar('https://fixture.invalid/a','booking');await b.testCalendar('booking','https://fixture.invalid/b');
 await assert.rejects(c.downloadCalendar('https://fixture.invalid/c','booking'),/ICAL_DAILY_FETCH_LIMIT/);
 assert.equal(fetches,2);
 const skipped=await c.syncExternalCalendar('booking','https://fixture.invalid/d','cron');
 assert.equal(skipped.status,'skipped');assert.equal(skipped.decision,'daily_fetch_limit');assert.equal(fetches,2);
});
test('budget errors fail closed, HTTP failures consume their slot, expired leases never fetch',async()=>{
 let fetches=0;
 const unavailable=await loader(async()=>({data:null,error:{message:'unavailable'}}),async()=>{fetches++;});
 await assert.rejects(unavailable.downloadCalendar('https://fixture.invalid/a','booking'),/ICAL_FETCH_BUDGET_UNAVAILABLE/);assert.equal(fetches,0);
 let count=0;
 const failure=await loader(async()=>({data:++count<=2?lease():{allowed:false},error:null}),async()=>{fetches++;return new Response('',{status:503});});
 await assert.rejects(failure.downloadCalendar('https://fixture.invalid/a','booking'),/ICAL_HTTP_503/);
 await assert.rejects(failure.downloadCalendar('https://fixture.invalid/a','booking'),/ICAL_HTTP_503/);
 await assert.rejects(failure.downloadCalendar('https://fixture.invalid/a','booking'),/ICAL_DAILY_FETCH_LIMIT/);assert.equal(fetches,2);
 const expired=await loader(async()=>({data:{...lease(),expiresAt:new Date(Date.now()-1000).toISOString()},error:null}),async()=>assert.fail('Expired day must not fetch'));
 await assert.rejects(expired.downloadCalendar('https://fixture.invalid/a','booking'),/ICAL_FETCH_WINDOW_EXPIRED/);
});
