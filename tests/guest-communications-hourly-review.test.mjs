import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { localDatabase } from "./postgres-fixture.mjs";
import { communicationWindowOpen, canRevealKeybox, portalExpired } from "../lib/guest-portal/eligibility.ts";

// Pure schedule simulator: assumes punctual UTC ticks, never invokes a workflow.
function nextTick(after, hourly) {
  const start = after.getTime();
  for (let offset = 1; offset <= 61 * 60; offset++) {
    const tick = new Date(start + offset * 1000);
    if (tick.getUTCSeconds() === 0 && tick.getUTCMilliseconds() === 0 &&
      (hourly ? tick.getUTCMinutes() === 17 : tick.getUTCMinutes() % 15 === 0)) return tick;
  }
  throw new Error("No tick");
}
function load(file, dependencies) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function("require", "exports", code)(name => {
    assert.ok(name in dependencies, `Unexpected dependency ${name}`);
    return dependencies[name];
  }, exports);
  return exports;
}
const common = { checkIn: "2032-12-26", checkOut: "2032-12-28", checkInTime: "16:00" };

test("hourly review: paid confirmation is queued without immediate email", async () => {
  let queued;
  const { queueConfirmation } = load("lib/guest-portal/communications.ts", {
    "server-only": {},
    "@/lib/supabase/admin": { createAdminClient: () => ({ from: table => {
      assert.equal(table, "reservation_communications");
      return { upsert: async (data, options) => { queued = { data, options }; return { error: null }; } };
    } }) },
    "@/lib/email": { sendGuestCommunication: () => assert.fail("No email in queueConfirmation") },
    "@/lib/site-config": {}, "./eligibility": {}, "./settings": {},
    "./repository": { ensureGuestPortalToken: async () => "fixture-token" },
  });
  assert.equal(await queueConfirmation("fixture-reservation"), "fixture-token");
  assert.equal(queued.data.type, "confirmation");
  assert.equal(queued.data.status, "pending");
  assert.equal(queued.options.ignoreDuplicates, true);
  const webhook = readFileSync("app/api/stripe/webhook/route.ts", "utf8");
  assert.match(webhook, /await queueConfirmation\(id\)/);
  assert.doesNotMatch(webhook, /\b(?:sendConfirmation|sendGuestCommunication|processGuestCommunications)\s*\(/);
});

test("hourly review: confirmation could wait 59 minutes instead of 12", () => {
  const paid = new Date("2032-12-24T08:18:00Z");
  assert.equal((nextTick(paid, true) - paid) / 60000, 59);
  assert.equal((nextTick(paid, false) - paid) / 60000, 12);
});

test("hourly review: retry near arrival misses access email window, quarter-hour still catches it", () => {
  // Could be a retry of an older booking: does not assume same-day direct booking is allowed.
  const retryDue = new Date("2032-12-26T14:18:00Z"); // Paris 15:18, check-in at 16:00.
  const quarter = nextTick(retryDue, false), hourly = nextTick(retryDue, true);
  assert.equal(quarter.toISOString(), "2032-12-26T14:30:00.000Z");
  assert.equal(hourly.toISOString(), "2032-12-26T15:17:00.000Z");
  assert.equal(communicationWindowOpen({ ...common, type: "access_48h", now: quarter }), true);
  assert.equal(communicationWindowOpen({ ...common, type: "access_48h", now: hourly }), false);
});

test("hourly review: H-48 portal permission is computed on demand independently of cron", () => {
  const input = { checkIn: common.checkIn, checkInTime: "16:00", status: "confirmed", paymentStatus: "paid", source: "direct" };
  assert.equal(canRevealKeybox({ ...input, now: new Date("2032-12-24T14:59:59Z") }), false);
  assert.equal(canRevealKeybox({ ...input, now: new Date("2032-12-24T15:00:00Z") }), true);
  assert.equal(communicationWindowOpen({ ...common, type: "access_48h", now: new Date("2032-12-24T15:17:00Z") }), true);
  assert.equal(canRevealKeybox({ ...input, now: new Date("2032-12-26T15:00:00Z") }), false);
});

test("hourly review: prearrival/review move to 10:17 Paris and checkout to 09:17", () => {
  for (const [type, start, delay] of [
    ["pre_arrival", "2032-12-24T09:00:00Z", 17],
    ["checkout_reminder", "2032-12-28T07:30:00Z", 47],
    ["post_stay_review", "2032-12-29T09:00:00Z", 17],
  ]) {
    const now = new Date(start), tick = nextTick(now, true);
    assert.equal((tick - now) / 60000, delay);
    assert.equal(communicationWindowOpen({ ...common, type, now: tick }), true);
  }
});

test("hourly review: date-bound communications are not caught up the next day", () => {
  assert.equal(communicationWindowOpen({ ...common, type: "pre_arrival", now: new Date("2032-12-25T10:00:00Z") }), false);
  assert.equal(communicationWindowOpen({ ...common, type: "checkout_reminder", now: new Date("2032-12-29T10:00:00Z") }), false);
  assert.equal(communicationWindowOpen({ ...common, type: "post_stay_review", now: new Date("2032-12-30T10:00:00Z") }), false);
  // A retry first eligible at 23:18 Paris would be lost at the next hourly tick after midnight.
  const due = new Date("2032-12-24T22:18:00Z");
  assert.equal(communicationWindowOpen({ ...common, type: "pre_arrival", now: nextTick(due, false) }), true);
  assert.equal(communicationWindowOpen({ ...common, type: "pre_arrival", now: nextTick(due, true) }), false);
});

test("hourly review: SQL can select ancient pending confirmations but not stale processing or future retries", async () => {
  const db = await localDatabase();
  try {
    await db.exec(`insert into public.reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source)
      select name,'2020-01-01'::date,'2020-01-02'::date,1,'Fixture','Test','fixture@example.test','0000000000',1,10000,0,0,10000,'eur','paid','confirmed','booking'
      from unnest(array['OLD-PENDING','OLD-FAILED','OLD-PROCESSING','OLD-SENT','OLD-CANCELLED','OLD-FUTURE-RETRY','OLD-FUTURE-SCHEDULE','OLD-NONE']) name;
      insert into public.reservation_communications(reservation_id,type,status,sent_at,next_attempt_at,scheduled_for)
      select id,'confirmation',case reference when 'OLD-FAILED' then 'failed' when 'OLD-PROCESSING' then 'processing' when 'OLD-SENT' then 'sent' when 'OLD-CANCELLED' then 'cancelled' else 'pending' end,
        case when reference='OLD-SENT' then '2020-01-01'::timestamptz else null end,
        case when reference='OLD-FUTURE-RETRY' then '2035-01-01'::timestamptz else null end,
        case when reference='OLD-FUTURE-SCHEDULE' then '2035-01-01'::timestamptz else '2020-01-01'::timestamptz end
      from public.reservations where reference <> 'OLD-NONE';`);
    const { rows } = await db.query(`select r.reference from public.guest_communication_candidates('2032-12-24T10:00:00Z',null,100) c join public.reservations r on r.id=c.id order by r.reference`);
    assert.deepEqual(rows.map(x => x.reference), ["OLD-FAILED", "OLD-FUTURE-SCHEDULE", "OLD-PENDING"]);
    assert.equal(portalExpired("2020-01-02", 7, new Date("2032-12-24T10:00:00Z")), true);
  } finally { await db.close(); }
});

test("hourly review: keep current schedule; access_ready has no automatic sender in the type list", () => {
  assert.match(readFileSync(".github/workflows/guest-communications.yml", "utf8"), /cron: "\*\/15 \* \* \* \*"/);
  const source = readFileSync("lib/guest-portal/communications.ts", "utf8");
  const automatic = source.slice(source.indexOf("const types:"), source.indexOf("for (const type of types)"));
  assert.doesNotMatch(automatic, /"access_ready"/);
  assert.match(source, /Math\.min\(3600,60\*2\*\*Math\.min\(claimed\.attempt_count,6\)\)/);
});
