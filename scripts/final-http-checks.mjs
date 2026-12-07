import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync, openSync, closeSync } from "node:fs";
const origin="http://127.0.0.1:3100";
// Test-process environment only. Never change .env files or contact live services.
const env={...process.env,NEXT_TELEMETRY_DISABLED:"1"};
for(const name of Object.keys(env))if(/SUPABASE|STRIPE|RESEND|UPSTASH|GOOGLE_BUSINESS|ICAL|CRON_SECRET|VERCEL/.test(name))env[name]="";
const output=openSync("reports/final-http-server.log","w");
const server=spawn(process.execPath,["node_modules/next/dist/bin/next","start","--hostname","127.0.0.1","--port","3100"],{env,windowsHide:true,stdio:["ignore",output,output]});
try{
 let ready=false;
 for(let i=0;i<80;i++){try{if((await fetch(origin+"/robots.txt")).ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,200));}
 assert.ok(ready,"Local production server did not start");
 await promisify(execFile)(process.execPath,["scripts/smoke-fluid.mjs"],{env:{...env,SMOKE_ORIGIN:origin},windowsHide:true});
 const checks=[];
 const direct=await fetch(origin+"/api/stripe/create-checkout-session",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
 assert.equal(direct.status,409);assert.equal((await direct.json()).code,"MANUAL_APPROVAL_REQUIRED");
 checks.push({path:"/api/stripe/create-checkout-session",status:409});
 for(const path of ["/recherche?q=sauna","/en/recherche?q=champagne","/blog/recherche?q=sauna"]){
  const response=await fetch(origin+path);const html=await response.text();
  assert.equal(response.status,200);assert.match(html,/noindex/);checks.push({path,status:response.status,cache:response.headers.get("x-nextjs-cache")});
 }
 const manifest=JSON.parse(readFileSync(".next/prerender-manifest.json","utf8"));
 const redirects=JSON.parse(readFileSync(".next/routes-manifest.json","utf8")).redirects;
 const statuses={};
 const baseline=JSON.parse(readFileSync("reports/final-baseline.json","utf8"));
 for(const {route} of baseline.routes.filter(item=>!item.route.startsWith("/_"))){
  const response=await fetch(origin+route,{redirect:"manual"});const redirect=redirects.find(item=>item.source===route);assert.equal(response.status,redirect?.statusCode??manifest.routes[route].initialStatus??200,route);if(redirect)assert.equal(new URL(response.headers.get("location"),origin).pathname,redirect.destination);statuses[response.status]=(statuses[response.status]??0)+1;
  if(response.headers.get("content-type")?.includes("text/html"))assert.ok(!(await response.text()).includes("http://localhost:3000"),route);
 }
 const removed=baseline.routes.filter(({route})=>!manifest.routes[route]);assert.deepEqual(removed,[]);
 const summary={checks,statuses,baselineUrlsChecked:baseline.routes.filter(item=>!item.route.startsWith("/_")).length,internalArtifacts:baseline.routes.filter(item=>item.route.startsWith("/_")).map(item=>item.route),prerenderedUrls:Object.keys(manifest.routes).length,removed};
 writeFileSync("reports/final-http.json",JSON.stringify(summary,null,2)+"\n");
 console.log(JSON.stringify(summary));
}finally{server.kill();closeSync(output);}
