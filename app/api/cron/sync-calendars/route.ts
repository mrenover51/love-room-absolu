import { isHealthySync } from "@/lib/calendar/health";
import { timingSafeEqual } from "node:crypto";import { syncAllCalendars } from "@/lib/calendar/sync";
function authorized(request:Request){const expected=process.env.CRON_SECRET,provided=request.headers.get("authorization")?.replace(/^Bearer\s+/i,"");if(!expected||!provided)return false;const a=Buffer.from(expected),b=Buffer.from(provided);return a.length===b.length&&timingSafeEqual(a,b)}
export async function GET(request:Request){if(!authorized(request))return Response.json({error:"Non autorisé"},{status:401});const results=await syncAllCalendars("cron");console.info("calendar_sync_completed",results);return Response.json({ok:results.every(isHealthySync),results},{status:!results.every(isHealthySync)?207:200})}
