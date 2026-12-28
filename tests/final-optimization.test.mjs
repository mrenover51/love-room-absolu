import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { analyticsPath, analyticsReferrer, analyticsMetadata } from "../lib/analytics/privacy.ts";
import { createRefreshCoordinator } from "../lib/calendar/refresh-coordinator.ts";
import { readPages } from "../lib/supabase/pagination.ts";

function load(file, dependencies) {
  const exports = {};
  const code=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  new Function("require","exports",code)(name=>{assert.ok(name in dependencies,`Unexpected import: ${name}`);return dependencies[name];},exports);
  return exports;
}

test("portal token: concurrent creators return the same persisted link",async()=>{
  let persisted=null;
  const db={from:()=>{
    let writing=false,onlyNull=false,value;
    const q={select(){return q;},eq(){return q;},is(){onlyNull=true;return q;},
      update(input){writing=true;value=input.guest_portal_token;return q;},
      async single(){return{data:{guest_portal_token:persisted},error:null};},
      async maybeSingle(){
        if(writing&&(!onlyNull||persisted===null)){persisted=value;return{data:{guest_portal_token:persisted},error:null};}
        return{data:null,error:null};
      }};return q;
  }};
  const {ensureGuestPortalToken}=load("lib/guest-portal/repository.ts",{
    "server-only":{},"node:crypto":await import("node:crypto"),
    "@/lib/supabase/admin":{createAdminClient:()=>db},"./eligibility":{},"./settings":{},
  });
  const tokens=await Promise.all([ensureGuestPortalToken("fixture"),ensureGuestPortalToken("fixture")]);
  assert.equal(tokens[0],tokens[1]);assert.equal(tokens[0],persisted);assert.match(persisted,/^[0-9a-f]{64}$/);
});

test("instrumentation: private URL and error credentials never reach logs",async()=>{
  const events=[],previous=console.error;
  const {onRequestError}=load("instrumentation.ts",{"@/lib/analytics/privacy":{analyticsPath}});
  console.error=(...args)=>events.push(args);
  const endpoint=process.env.MONITORING_WEBHOOK_URL;
  delete process.env.MONITORING_WEBHOOK_URL;
  try{
    await onRequestError(new Error("https://private.test/feed?token=credential"),{path:`/mon-sejour/${"a".repeat(64)}?secret=credential`,method:"GET"},{routePath:"/mon-sejour/[token]",routeType:"render"});
    assert.doesNotMatch(JSON.stringify(events),/credential|a{64}|private.test/);
    assert.match(JSON.stringify(events),/redacted/);
  }finally{console.error=previous;if(endpoint!==undefined)process.env.MONITORING_WEBHOOK_URL=endpoint;}
});
test("analytics: private paths, query strings, refs and metadata are redacted on both sides",()=>{
  const secret="a".repeat(64);
  assert.equal(analyticsPath(`/mon-sejour/${secret}?token=private#payment`),"/mon-sejour/[redacted]");
  assert.equal(analyticsPath("/reservation/succes?session_id=cs_test_secret"),"/reservation/succes");
  assert.equal(analyticsReferrer(`https://example.test/mon-sejour/${secret}?token=private`),"https://example.test");
  const metadata=analyticsMetadata({token:secret,reference:"ABS-2026-SECRET",session_id:"cs_test_secret",destination:`/mon-sejour/${secret}`,value:100,locale:"fr",email:"private@example.test"});
  assert.deepEqual(metadata,{destination:"/mon-sejour/[redacted]",value:100,locale:"fr"});
  assert.equal(analyticsReferrer("malformed"),undefined);
});
test("Realtime: a burst yields one refresh, hidden tabs pause and visibility resumes",async()=>{
  let visible=true,count=0;
  const coordinator=createRefreshCoordinator(()=>count++,()=>visible,15);
  for(let i=0;i<100;i++)coordinator.notify();
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(count,1);
  visible=false;
  for(let i=0;i<100;i++)coordinator.notify();
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(count,1);
  visible=true;coordinator.visibilityChanged();
  await new Promise(resolve=>setTimeout(resolve,35));
  assert.equal(count,2);coordinator.dispose();coordinator.notify();
  await new Promise(resolve=>setTimeout(resolve,35));assert.equal(count,2);
});
test("public availability: fresh SQL snapshot, no network downloader or parser dependency",async()=>{
  const calls=[];
  const {getAvailabilityData}=load("lib/booking/availability.ts",{
    "server-only":{},"./repository":{bookingRepository:{occupiedRanges:async()=>[]}},
    "./date-utils":{dateRangesOverlap:()=>false},
    "@/lib/supabase/repositories/reservation-repository":{SupabaseReservationRepository:class{}},
    "@/lib/supabase/admin":{createAdminClient:()=>({rpc:async(name,args)=>{calls.push({name,args});return{data:{ranges:[{start:"2030-01-01",end:"2030-01-03"}],statuses:{booking:"error"},synchronizedAt:"2026-12-01T00:00:00Z"},error:null}}})},
  });
  const previousURL=process.env.SUPABASE_URL,previousKey=process.env.SUPABASE_SERVICE_KEY;
  const primaryURL=process.env.NEXT_PUBLIC_SUPABASE_URL, primaryKey=process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_URL="https://fixture.invalid";process.env.SUPABASE_SERVICE_KEY="fixture-not-a-secret";
  try {
    const data=await getAvailabilityData("2030-01-01","2030-02-01");
    assert.equal(calls.length,1);assert.equal(calls[0].name,"public_availability_snapshot");
    assert.equal(data.synchronizedAt,"2026-12-01T00:00:00Z");assert.equal(data.statuses.booking,"error");
    assert.equal(data.ranges.length,1,"external failure must not discard persisted blocks");
  } finally {
    if(primaryURL===undefined)delete process.env.NEXT_PUBLIC_SUPABASE_URL;else process.env.NEXT_PUBLIC_SUPABASE_URL=primaryURL;
    if(primaryKey===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=primaryKey;
    if(previousURL===undefined)delete process.env.SUPABASE_URL;else process.env.SUPABASE_URL=previousURL;
    if(previousKey===undefined)delete process.env.SUPABASE_SERVICE_KEY;else process.env.SUPABASE_SERVICE_KEY=previousKey;
  }
});
test("manual checkout: direct service rejects before creating reservation or payment",async()=>{
  const {CheckoutService}=load("lib/stripe/checkout-service.ts",{
    "server-only":{},"@/lib/site-config":{siteConfig:{}},"./stripe-provider":{},
    "./create-checkout-session":{createReservationCheckoutSession:()=>assert.fail("Stripe called")},
    "./stripe-mapper":{},"@/lib/booking/workflow-settings":{MANUAL_APPROVAL_REQUIRED:true},
    "@/lib/supabase/services/reservation-service":{ReservationService:class{}},
    "@/lib/supabase/repositories/reservation-repository":{SupabaseReservationRepository:class{}},
  });
  const service=new CheckoutService({createReservation:()=>assert.fail("Reservation created")},{});
  await assert.rejects(service.create({}),/MANUAL_APPROVAL_REQUIRED/);
});
test("iCal imports: identical concurrent downloads coalesce and oversize streams stop before parsing",async()=>{
  let fetches=0,parses=0,cancelled=false;
  const {downloadCalendar}=load("lib/calendar/sync.ts",{
    "server-only":{},"node:crypto":await import("node:crypto"),"node:net":await import("node:net"),
    "node:dns/promises":{lookup:async()=>[{address:"8.8.8.8"}]},
    "@/lib/supabase/admin":{createAdminClient:()=>({rpc:async()=>({data:{allowed:true,serverNow:new Date().toISOString(),expiresAt:new Date(Date.now()+3600000).toISOString()},error:null})})},"@/lib/calendar/sources":{},"@/lib/calendar/event-kind":{},
    "@/lib/calendar/health":await import("../lib/calendar/health.ts"),
    "@/lib/booking/ical":{parseIcal:(_content,source)=>{parses++;return[{source,uid:"fixture",start:"2030-01-01",end:"2030-01-02"}];}},
  });
  const previous=global.fetch;
  try{
    global.fetch=async()=>{fetches++;await new Promise(r=>setTimeout(r,5));return new Response("BEGIN:VCALENDAR\nEND:VCALENDAR");};
    const sources=await Promise.all([downloadCalendar("https://fixture.example/ical","booking"),downloadCalendar("https://fixture.example/ical","airbnb")]);
    assert.equal(sources[0][0].source,"booking");assert.equal(sources[1][0].source,"airbnb");
    assert.equal(fetches,1);assert.equal(parses,1);
    global.fetch=async()=>new Response(new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(600000));},cancel(){cancelled=true;}}));
    await assert.rejects(downloadCalendar("https://fixture.example/large","booking"),/ICAL_TOO_LARGE/);
    assert.equal(cancelled,true);assert.equal(parses,1,"oversized stream must not reach parser");
  }finally{global.fetch=previous;}
});
test("private exports: pagination crosses PostgREST default row limits without dropping the final page",async()=>{
  const rows=Array.from({length:1201},(_,id)=>({id})),calls=[],result=[];
  for await(const page of readPages(async(from,to)=>{calls.push([from,to]);return{data:rows.slice(from,to+1),error:null};}))result.push(...page);
  assert.equal(result.length,1201);assert.deepEqual(calls,[[0,499],[500,999],[1000,1499]]);
});
test("analytics collector: legacy and batched private tokens are removed before the single SQL write",async()=>{
  const writes=[];
  const {POST}=load("app/api/analytics/event/route.ts",{
    "next/server":{NextResponse:{json:Response.json}},"zod":await import("zod"),
    "@/lib/analytics/privacy":{analyticsPath,analyticsReferrer,analyticsMetadata},
    "@/lib/security/request":{rejectCrossSite:()=>false},
    "@/lib/security/assistant-guard":{WindowLimiter:class{consume(){return true;}},readBoundedJson:request=>request.json()},
    "@/lib/supabase/admin":{createAdminClient:()=>({from:()=>({upsert:async(rows)=>{writes.push(rows);return{error:null};}})})},
  });
  const secret="sensitive_private_token_"+"a".repeat(64);
  const event={sessionId:crypto.randomUUID(),event:"page_view",path:`/mon-sejour/${secret}?secret=private`,referrer:`https://example.test/mon-sejour/${secret}`,metadata:{reference:"ABS-2026-PRIVATE",token:secret,path:`/mon-sejour/${secret}`,locale:"fr"}};
  for(const payload of [event,{events:[{...event,eventId:crypto.randomUUID()},{...event,eventId:crypto.randomUUID()}]}]){
    assert.equal((await POST(new Request("https://example.test/api/analytics/event",{method:"POST",body:JSON.stringify(payload)}))).status,202);
  }
  assert.equal(writes.length,2);assert.equal(writes[1].length,2);
  assert.doesNotMatch(JSON.stringify(writes),/sensitive_private_token|ABS-2026-PRIVATE|secret=private/);
  assert.equal(writes[0][0].path,"/mon-sejour/[redacted]");
  const anonymous=`anon-${crypto.randomUUID()}`;
  assert.equal(analyticsMetadata({transaction_id:anonymous}).transaction_id,anonymous);
  assert.deepEqual(analyticsMetadata({transaction_id:"ABS-2026-PRIVATE"}),{});
});
test("optional Redis outage: public booking keeps bounded local protection, assistant fails closed",async()=>{
  const {allowPublicRequest,allowAssistantRequest}=load("lib/security/assistant-guard.ts",{"node:crypto":await import("node:crypto")});
  const previousFetch=global.fetch,url=process.env.UPSTASH_REDIS_REST_URL,token=process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL="https://fixture.invalid";process.env.UPSTASH_REDIS_REST_TOKEN="fixture-not-a-secret";
  global.fetch=async()=>{throw new Error("fixture offline");};
  try{
    const request=new Request("https://example.test/api/availability",{headers:{"x-forwarded-for":"198.51.100.10"}});
    assert.equal(await allowPublicRequest(request,"fixture-public",2),true);
    assert.equal(await allowPublicRequest(request,"fixture-public",2),true);
    assert.equal(await allowPublicRequest(request,"fixture-public",2),false);
    await assert.rejects(allowAssistantRequest(request),/fixture offline/);
  }finally{
    global.fetch=previousFetch;
    if(url===undefined)delete process.env.UPSTASH_REDIS_REST_URL;else process.env.UPSTASH_REDIS_REST_URL=url;
    if(token===undefined)delete process.env.UPSTASH_REDIS_REST_TOKEN;else process.env.UPSTASH_REDIS_REST_TOKEN=token;
  }
});
test("private export stream: slow consumers do not trigger unbounded database prefetch",async()=>{
  const rows=Array.from({length:1201},(_,id)=>({id}));let reads=0;
  const {GET}=load("app/api/admin/export/route.ts",{
    "@/lib/supabase/pagination":{readPages},"next/server":{NextResponse:{json:Response.json}},"zod":await import("zod"),
    "@/lib/supabase/server":{createSupabaseServerClient:async()=>({auth:{getUser:async()=>({data:{user:{id:"fixture-admin"}}})},from:()=>({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{role:"admin"}})})})},
    "@/lib/supabase/admin":{createAdminClient:()=>({from:()=>{let from=0,to=0;const q={select(){return q;},order(){return q;},range(a,b){from=a;to=b;return q;},abortSignal(){return q;},then(resolve){reads++;return Promise.resolve({data:rows.slice(from,to+1),error:null}).then(resolve);}};return q;}})},
  });
  const response=await GET(new Request("https://example.test/api/admin/export?type=clients"));
  await new Promise(resolve=>setTimeout(resolve,15));
  assert.equal(reads,0,"No history should be read before the consumer advances past the BOM");
  const csv=await response.text();
  assert.equal(reads,3);assert.equal((csv.match(/\r\n/g)??[]).length,1202);
  assert.match(response.headers.get("cache-control"),/private, no-store/);
});
