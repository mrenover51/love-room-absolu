import test from "node:test";
import assert from "node:assert/strict";
import { WindowLimiter, readBoundedJson } from "../lib/security/assistant-guard.ts";
import { readFileSync } from "node:fs";
import ts from "typescript";
import * as eligibility from "../lib/guest-portal/eligibility.ts";

test("assistant: bounded limiter rejects excess requests and recovers after expiry", () => {
  const limiter = new WindowLimiter(2);
  assert.equal(limiter.consume("a", 2, 0), true);
  assert.equal(limiter.consume("a", 2, 1), true);
  assert.equal(limiter.consume("a", 2, 2), false);
  assert.equal(limiter.consume("b", 2, 2), true);
  assert.equal(limiter.consume("c", 2, 2), false);
  assert.equal(limiter.consume("c", 2, 60_003), true);
  assert.equal(limiter.consume("a", 2, 60_004), true);
});

test("assistant: rejects oversized bodies even without Content-Length", async () => {
  const request = new Request("https://example.test/api/assistant", {
    method: "POST", body: JSON.stringify({ query: "x".repeat(9000) }),
  });
  await assert.rejects(() => readBoundedJson(request), /BODY_TOO_LARGE/);
  assert.deepEqual(await readBoundedJson(new Request("https://example.test", {method:"POST",body:'{"query":"bonjour"}'})), {query:"bonjour"});
});

function communicationsHarness() {
  const calls = [];
  const types = ["confirmation", "pre_arrival", "access_48h", "checkout_reminder", "post_stay_review"];
  const reservation = { id: "reservation", status: "confirmed", payment_status: "paid", source: "direct", guest_email: "guest@example.test", guest_portal_token: "existing-token", reservation_communications: types.map(type => ({type, sent_at:"2026-12-01T10:00:00Z"})) };
  const db = { rpc:async()=>({data:[{id:"reservation"}],error:null}), from(table) {
    calls.push(["from",table]);
    const query = {
      select() { return query; }, order() { return query; }, or() { return query; },
      eq(key,value) { calls.push(["eq",key,value]); return query; },
      upsert() { calls.push(["upsert"]); return query; },
      update() { calls.push(["update"]); return query; },
      neq() { return query; }, is() { return query; }, in() { return query; },
      maybeSingle: async () => ({ data:{id:"claim",attempt_count:0},error:null }),
      then(resolve) { return Promise.resolve({data:table==="reservations"?[reservation]:null,error:null}).then(resolve); },
    };
    return query;
  }};
  const dependencies = {
    "server-only": {},
    "@/lib/supabase/admin": {createAdminClient:()=>db},
    "@/lib/email": {sendGuestCommunication:async()=>{calls.push(["send"]);return "provider-id";}},
    "@/lib/site-config": {siteConfig:{url:"https://example.test"}},
    "./eligibility": eligibility,
    "./settings": {getGuestExperienceSettings:async()=>({})},
    "./repository": {ensureGuestPortalToken:async()=>{throw new Error("Unexpected token generation");}},
  };
  const code=ts.transpileModule(readFileSync("lib/guest-portal/communications.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
  const exported={};
  new Function("require","exports",code)(name=>{assert.ok(name in dependencies,name);return dependencies[name];},exported);
  return {run:exported.processGuestCommunications,calls};
}

test("communications: already sent messages cause no claim, upsert or email", async () => {
  const {run,calls}=communicationsHarness();
  assert.deepEqual(await run(new Date("2026-12-07T10:00:00Z")),[]);
  assert.ok(calls.some(call=>call[0]==="eq"&&call[1]==="status"&&call[2]==="confirmed"));
  assert.ok(!calls.some(call=>["send","update","upsert"].includes(call[0])));
});

test("communications: an explicit forced resend still claims and sends", async () => {
  const {run,calls}=communicationsHarness();
  const result=await run(new Date("2026-12-07T10:00:00Z"),{reservationId:"reservation",type:"confirmation",force:true});
  assert.equal(result.length,1);
  assert.equal(result[0].status,"sent");
  assert.equal(calls.filter(call=>call[0]==="send").length,1);
  assert.ok(calls.some(call=>call[0]==="update"));
});
