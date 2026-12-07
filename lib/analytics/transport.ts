import { analyticsMetadata, analyticsPath, analyticsReferrer } from "./privacy";
type Event = Record<string, unknown> & { eventId: string };
const queue: Event[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let installed = false;
let inFlight = false;
function consent() {
  try { return Boolean(JSON.parse(localStorage.getItem("absolu-consent") ?? "{}").analytics); }
  catch { return false; }
}
export function queueAnalytics(event: string, data: Record<string, unknown> = {}) {
  if (typeof window === "undefined" || !consent()) return;
  if (!installed) {
    installed = true;
    addEventListener("pagehide", () => { void flush(true); });
    document.addEventListener("visibilitychange", () => { if (document.hidden) void flush(true); });
  }
  let sessionId = sessionStorage.getItem("absolu-analytics-session");
  if (!sessionId) { sessionId = crypto.randomUUID(); sessionStorage.setItem("absolu-analytics-session", sessionId); }
  if (queue.length >= 100) { const i=queue.findIndex(item=>item.event==="click"||item.event==="scroll");queue.splice(i<0?0:i,1); }
  const last=queue.at(-1);
  if(event==="page_view" && last?.event==="page_view" && last.path===analyticsPath(location.pathname))return;
  const metrics=Object.fromEntries(["value","scrollDepth","x","y"].filter(key=>typeof data[key]==="number").map(key=>[key,data[key]]));
  queue.push({ ...metrics, eventId: crypto.randomUUID(), sessionId, event,
    path: analyticsPath(location.pathname), referrer: analyticsReferrer(document.referrer),
    metadata: analyticsMetadata(data.metadata as Record<string, unknown> | undefined) });
  while (new TextEncoder().encode(JSON.stringify({events:queue})).byteLength>30000 && queue.length>1) { const i=queue.findIndex(item=>item.event==="click"||item.event==="scroll");queue.splice(i<0?0:i,1); }
  if (queue.length >= 20) void flush();
  else if (!timer) timer = setTimeout(() => { timer = undefined; void flush(); }, 2000);
}
async function flush(beacon = false) {
  if (!consent()) { queue.length = 0; return; }
  if (!queue.length || inFlight && !beacon) return;
  if (timer) { clearTimeout(timer); timer = undefined; }
  const events = queue.slice(0, 20);
  while (new TextEncoder().encode(JSON.stringify({ events })).byteLength > 30000 && events.length > 1) events.pop();
  const body = JSON.stringify({ events });
  if (beacon && navigator.sendBeacon?.("/api/analytics/event", new Blob([body], { type: "application/json" }))) {
    for (const item of events) { const i = queue.indexOf(item); if (i >= 0) queue.splice(i, 1); }
    if(queue.length) void flush(true);
    return;
  }
  inFlight = true;
  try {
    const response = await fetch("/api/analytics/event", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true, referrerPolicy:"no-referrer" });
    if (response.ok) for (const item of events) { const i = queue.indexOf(item); if (i >= 0) queue.splice(i, 1); }
  } catch { /* bounded queue; the same event IDs survive the next flush */ }
  finally { inFlight = false; }
}
