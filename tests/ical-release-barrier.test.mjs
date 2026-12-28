import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {blocksIcalRelease} from '../lib/security/ical-release-barrier.ts';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
// Match Next's Node bootstrap before its server test helpers create async stores.
require('next/dist/server/node-environment-baseline');
const {unstable_doesMiddlewareMatch}=require('next/experimental/testing/server');
const paths=['/api/reservation-request','/api/stripe/create-checkout-session','/api/gifts/checkout','/api/contact','/api/admin/calendar/move','/admin/demandes-reservation','/admin/actions','/fr/reservation'];

test('controlled cutover admits only the existing authenticated GET sync cron while approvals stay frozen',()=>{
 assert.equal(blocksIcalRelease('/api/cron/sync-calendars','GET','1',true),false);
 assert.equal(blocksIcalRelease('/api/cron/sync-calendars','GET','1'),true);
 for(const method of ['POST','PATCH','DELETE','OPTIONS'])assert.equal(blocksIcalRelease('/api/cron/sync-calendars',method,'1',true),true);
 for(const p of [...paths,'/api/ical/sync','/api/ical/test','/api/cron/guest-communications','/api/cron/sync-calendars-extra'])assert.equal(blocksIcalRelease(p,'POST','1',true),true,p);
 const route=readFileSync('app/api/cron/sync-calendars/route.ts','utf8');
 assert.ok(route.indexOf('if(!authorized(request))') < route.indexOf('await syncAllCalendars('));
 assert.match(route,/timingSafeEqual/);
});
test('release fence blocks mutation entries, server actions and GET producers; disabled fence changes nothing',()=>{
 for(const p of paths){assert.equal(blocksIcalRelease(p,'POST','1'),true,p);assert.equal(blocksIcalRelease(p,'PATCH','1'),true,p);assert.equal(blocksIcalRelease(p,'POST',undefined),false,p);}
 for(const p of ['/api/ical/test','/api/ical/sync/','/api/ical/import','/api/cron/sync-calendars','/api/cron/guest-communications','/api/cron/expire-reservation-requests'])assert.equal(blocksIcalRelease(p,'GET','1'),true,p);
 assert.equal(blocksIcalRelease('/admin/actions','POST','mistyped'),true,'Invalid flag fails closed');
});
test('payment and delivery callbacks remain on their authenticated routes; safe calendar reads remain available',()=>{
 for(const p of ['/api/stripe/webhook','/api/resend/webhook/'])assert.equal(blocksIcalRelease(p,'POST','1'),false);
 for(const p of ['/api/availability','/api/booking-config','/api/ical/export','/admin/calendrier','/fr']){
  if(p==='/api/ical/export')assert.equal(blocksIcalRelease(p,'GET','1'),true,'Fence pauses exports during cutover too');
  else assert.equal(blocksIcalRelease(p,'GET','1'),false);
 }
});
test('actual Proxy returns before route/auth/SQL writes when frozen; webhook/public hot paths are not added to matcher',()=>{
 const source=readFileSync('proxy.ts','utf8');const exports={};let databaseReads=0,auth=0;
 const response={json:(body,init)=>({body,...init}),next:()=>({next:true})};
 const deps={'@/lib/security/ical-release-barrier':{blocksIcalRelease},'@/lib/security/maintenance-cache':{readSharedMaintenance:async()=>null,writeSharedMaintenance:async()=>{}},'next/server':{NextResponse:response},'@supabase/supabase-js':{createClient:()=>{databaseReads++;assert.fail('Frozen path must not query maintenance');}},'@/lib/supabase/proxy':{updateSession:()=>{auth++;return {auth:true};}},'@/lib/i18n/config':{isLocale:()=>false},'@/lib/i18n/routing':{}};
 new Function('require','exports','process',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(p=>deps[p],exports,{env:{ICAL_RELEASE_FREEZE:'1'}});
 return (async()=>{
  for(const p of paths.filter(p=>!p.startsWith('/fr'))){const r=await exports.proxy({nextUrl:{pathname:p},method:'POST'});assert.equal(r.status,503);assert.equal(r.headers['cache-control'],'private, no-store');}
  assert.equal((await exports.proxy({nextUrl:{pathname:'/api/stripe/webhook'},method:'POST'})).next,true);
  assert.equal(auth,0);assert.equal(databaseReads,0);
  for(const p of ['/api/reservation-request','/api/admin/:path*','/api/ical/:path*','/api/cron/:path*'])assert.ok(exports.config.matcher.includes(p));
  for(const p of ['/api/:path*','/api/stripe/webhook','/api/availability','/api/analytics/event'])assert.equal(exports.config.matcher.includes(p),false);
  for(const p of [...paths.filter(p=>!p.includes('/admin/actions')),'/api/ical/sync','/api/cron/guest-communications'])assert.equal(unstable_doesMiddlewareMatch({config:exports.config,nextConfig:{},url:'https://fixture.invalid'+p}),true,p);
  for(const p of ['/api/stripe/webhook','/api/resend/webhook','/api/availability','/api/booking-config','/api/analytics/event'])assert.equal(unstable_doesMiddlewareMatch({config:exports.config,nextConfig:{},url:'https://fixture.invalid'+p}),false,p);
 })();
});
