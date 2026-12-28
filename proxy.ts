import {readSharedMaintenance,writeSharedMaintenance} from "@/lib/security/maintenance-cache";
import {blocksIcalRelease} from "@/lib/security/ical-release-barrier";
import type {NextRequest} from "next/server";
import {NextResponse} from "next/server";
import {createClient} from "@supabase/supabase-js";
import {updateSession} from "@/lib/supabase/proxy";
import {isLocale} from "@/lib/i18n/config";
import {routeForLocalizedSection} from "@/lib/i18n/routing";
// Proxy fetches are not covered by the Next Data Cache. Coalesce checks per warm
// instance; optional shared Redis contains only the public maintenance flag.
let maintenance: { enabled: boolean; expires: number } | undefined;
let maintenanceCheck: Promise<boolean> | undefined;
async function maintenanceEnabled() {
  if (maintenance && maintenance.expires > Date.now()) return maintenance.enabled;
  if (maintenanceCheck) return maintenanceCheck;
  maintenanceCheck = (async () => {
    const shared=await readSharedMaintenance();
    if(shared){maintenance=shared;return shared.enabled;}
    const url=process.env.NEXT_PUBLIC_SUPABASE_URL??process.env.SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE_KEY??process.env.SUPABASE_SERVICE_KEY;
    if (!url || !key) return false;
    try {
      const {data,error}=await createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}}).from("settings").select("value").eq("key","maintenance").abortSignal(AbortSignal.timeout(2500)).maybeSingle();
      if(error) throw error;
      const enabled=(data?.value as {enabled?:boolean}|null)?.enabled===true;
      maintenance={enabled,expires:Date.now()+30_000};
      await writeSharedMaintenance(maintenance);
      return enabled;
    } catch {
      console.error("maintenance_state_unavailable");
      const enabled=maintenance?.enabled??false;
      maintenance={enabled,expires:Date.now()+5_000};
      return enabled;
    }
  })();
  try { return await maintenanceCheck; } finally { maintenanceCheck=undefined; }
}
export async function proxy(request:NextRequest){
  if(blocksIcalRelease(request.nextUrl.pathname,request.method,process.env.ICAL_RELEASE_FREEZE,process.env.ICAL_RELEASE_SYNC_ALLOWED === "1"))
    return NextResponse.json({error:"Maintenance temporaire des opérations de réservation.",code:"ICAL_RELEASE_FROZEN"},{status:503,headers:{"retry-after":"120","cache-control":"private, no-store"}});
  // Only explicitly matched mutation APIs enter Proxy. No maintenance SQL/Redis
  // lookup on API paths; public availability and webhooks retain their hot paths.
  if(request.nextUrl.pathname.startsWith("/api/"))return NextResponse.next();
  if(request.nextUrl.pathname.startsWith("/admin"))return updateSession(request);
  if(request.nextUrl.pathname==="/maintenance")return NextResponse.next();
  const segments=request.nextUrl.pathname.split("/").filter(Boolean),localizedLocale=segments[0];
  if(isLocale(localizedLocale)){
    const valid=segments.length===1||(segments.length===2&&(segments[1]==="recherche"||segments[1]==="reservation"||Boolean(routeForLocalizedSection(localizedLocale,segments[1]))))||(segments.length===3&&segments[1]==="reservation"&&segments[2]==="succes");
    if(!valid)return NextResponse.rewrite(new URL("/_not-found",request.url),{status:404,headers:{"x-robots-tag":"noindex, nofollow"}});
  }
  if(await maintenanceEnabled())return NextResponse.rewrite(new URL("/maintenance",request.url));
  return NextResponse.next();
}
export const config={matcher:["/admin/:path*","/api/reservation-request","/api/stripe/create-checkout-session","/api/gifts/checkout","/api/contact","/api/admin/:path*","/api/ical/:path*","/api/cron/:path*","/((?!api|_next/|images/|videos/|fonts/|favicon.ico|robots.txt|google2f4a617027920e9f\\.html$|sitemap.xml|manifest.webmanifest|icon|apple-icon|opengraph-image|maintenance|sw.js|media/|llms(?:-full)?\\.txt|[^/]+\\.(?:png|jpe?g|webp|avif|gif|svg|ico|woff2?|ttf|css|js|mp4|webm|pdf)$).*)"]};
