import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

function load(file, dependencies={}, browserWindow) {
  const exports={};
  const code=ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  new Function("window","require","exports",code)(browserWindow,name=>{assert.ok(name in dependencies,`Unexpected import: ${name}`);return dependencies[name];},exports);
  return exports;
}

test("Lighthouse: realistic category floors retain budgets and fail on actual console/ARIA errors",()=>{
  const config=JSON.parse(readFileSync("lighthouserc.json","utf8"));
  for(const name of ['performance','accessibility','best-practices'])assert.deepEqual(config.ci.assert.assertions[`categories:${name}`],['error',{minScore:0.95}]);
  assert.deepEqual(config.ci.assert.assertions['categories:seo'],['error',{minScore:1}]);
  for(const name of ['errors-in-console','inspector-issues','aria-required-children','aria-required-parent','label-content-name-mismatch'])assert.deepEqual(config.ci.assert.assertions[name],['error',{minScore:1}]);
  assert.equal(config.ci.collect.numberOfRuns,3);
  assert.equal(config.ci.collect.settings.skipAudits,undefined);
  assert.equal(config.ci.assert.assertions['largest-contentful-paint'][1].maxNumericValue,2500);
  assert.equal(config.ci.assert.assertions['total-blocking-time'][1].maxNumericValue,200);
  assert.equal(config.ci.assert.assertions['cumulative-layout-shift'][1].maxNumericValue,0.1);
  assert.equal(JSON.parse(readFileSync('vercel.json','utf8')).git.deploymentEnabled['optimisation-vercel'],false);
});

test("strict CSP: browser validation uses no JIT and preserves server acceptance/rejection",async()=>{
  const {z}=await import('zod');
  const previous={...z.config()};
  const dependencies={zod:{z},'./constants':{BOOKING_CONFIG:{minimumNights:1,maximumNights:7,maximumGuests:2}},'./date-utils':{nightsBetween:(a,b)=>(Date.parse(b)-Date.parse(a))/86400000}};
  try{
    z.config({jitless:false});
    const server=load('lib/booking/validation.ts',dependencies).reservationRequestSchema;
    assert.equal(z.config().jitless,false,'Server JIT mode must stay unchanged');
    const valid={checkIn:'2099-01-05',checkOut:'2099-01-07',extraKeys:[],firstName:'Test',lastName:'Fixture',email:'TEST@example.test',phone:'0000000000',guestCount:2,acceptTerms:true,acceptPrivacy:true};
    const samples=[valid,{...valid,guestCount:3},{...valid,email:'invalid'},{...valid,acceptTerms:false},{...valid,checkOut:valid.checkIn},{...valid,website:'spam'}];
    const expected=samples.map(sample=>server.safeParse(sample));
    const browser=load('lib/booking/validation.ts',dependencies,{}).reservationRequestSchema;
    assert.equal(z.config().jitless,true);
    for(const [index,sample] of samples.entries()){
      const actual=browser.safeParse(sample);
      assert.equal(actual.success,expected[index].success);
      if(actual.success)assert.deepEqual(actual.data,expected[index].data);
      else assert.deepEqual(actual.error.issues,expected[index].error.issues);
    }
  }finally{z.config({...previous,jitless:previous.jitless});}
});

test("CSP: only loopback omits HTTPS upgrading; map frames are narrowly permitted",async()=>{
  const config=load('next.config.ts').default;
  const rules=await config.headers();
  const common=rules.find(rule=>rule.headers.some(header=>header.key==='Content-Security-Policy')&&!rule.has);
  const policy=common.headers.find(header=>header.key==='Content-Security-Policy').value;
  assert.match(policy,/upgrade-insecure-requests/);
  assert.match(policy,/https:\/\/www\.google\.com\/maps/);
  assert.doesNotMatch(policy,/frame-src[^;]*\*/);
  const local=rules.find(rule=>rule.has?.[0].type==='host');
  const hosts=new RegExp(`^(?:${local.has[0].value})$`);
  for(const host of ['localhost','127.0.0.1'])assert.ok(hosts.test(host));
  for(const host of ['love-room-absolu.fr','example.vercel.app','localhost.evil.test'])assert.equal(hosts.test(host),false);
  const localPolicy=local.headers[0].value;
  assert.equal(localPolicy,policy.replace('; upgrade-insecure-requests',''));
});

test("calendar SSR: month tables contain week rows and keep native date buttons",()=>{
  const {DateRangePicker}=load('components/reservation/date-range-picker.tsx',{
    '@/lib/public/fetch':{publicFetch:()=>{throw new Error('SSR must not fetch');}},
    'react':React,'react/jsx-runtime':jsxRuntime,'lucide-react':{ChevronLeft:()=>null,ChevronRight:()=>null},
    '@/lib/booking/constants':{BOOKING_CONFIG:{availabilityMonths:12}},
    '@/lib/booking/date-utils':{},
    '@/lib/booking/minimum-advance-days':{parisTodayIso:()=> '2030-01-01',minimumArrivalDate:()=> '2030-01-01'},
    './availability-legend':{AvailabilityLegend:()=>null},
    '@/lib/i18n/booking':{intlLocale:{fr:'fr-FR'},bookingCopy:()=>({calendar:{title:'Dates',previous:'Previous',next:'Next',weekdays:['Lun','Mar','Mer','Jeu','Ven','Sam','Dim'],loadError:'Unavailable',available:'disponible'}})},
  });
  const html=renderToStaticMarkup(React.createElement(DateRangePicker,{checkIn:'',checkOut:'',minimumAdvanceDays:0,minimumNights:1,maximumNights:30,onChange:()=>{}}));
  assert.equal((html.match(/role="table"/g)??[]).length,2);
  assert.equal((html.match(/role="columnheader"/g)??[]).length,14);
  assert.equal((html.match(/aria-pressed="false"/g)??[]).length,59);
  assert.match(html,/role="row" class="grid grid-cols-7"/);
  assert.match(html,/role="cell"><button type="button"/);
  assert.doesNotMatch(html,/role="gridcell"|aria-selected/);
});
