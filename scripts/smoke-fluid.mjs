import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";

const origin = process.env.SMOKE_ORIGIN ?? "http://localhost:3100";
const checks = [];
for (const [path, status, language] of [
  ["/fr",200,"fr"], ["/en",200,"en"], ["/de/reservation",200,"de"],
  ["/blog",200,"fr"], ["/equipements/baignoire-balneo",200,"fr"],
  ["/equipements/audit-inconnu",404],
  ["/fr/section-inconnue-audit",404], ["/route-inconnue-audit/test",404],
  ["/api/availability?from=invalid&to=invalid",400],
  ["/api/cron/seo-audit",401],
]) {
  const response = await fetch(origin+path, {redirect:"manual"});
  const html = await response.text();
  assert.equal(response.status,status,path);
  if(language) assert.match(html,new RegExp(`<html lang="${language}"`));
  if(status===404) { assert.match(html,/Cette page n/); assert.match(html,/noindex/); }
  checks.push({path,status:response.status,cache:response.headers.get("cache-control"),nextCache:response.headers.get("x-nextjs-cache")});
}
for (const [headers,body,status] of [
  [{"content-type":"application/json"},JSON.stringify({query:"x".repeat(9000)}),413],
  [{"content-type":"application/json",origin:"https://invalid.example"},"{}",403],
]) {
  const response=await fetch(origin+"/api/assistant",{method:"POST",headers,body});
  assert.equal(response.status,status);
  checks.push({path:"/api/assistant",status});
}
for(let index=0;index<41;index++) {
  const response=await fetch(origin+"/api/assistant?session=invalid");
  assert.equal(response.status,index<40?200:429);
  assert.match(response.headers.get("cache-control"),/no-store/);
  if(index===40) assert.equal(response.headers.get("retry-after"),"60");
}
checks.push({path:"/api/assistant GET",rateLimit:"40/min; request 41 => 429"});
writeFileSync("reports/fluid-smoke.json",JSON.stringify(checks,null,2)+"\n");
console.log(`HTTP smoke checks passed: ${checks.length}`);
