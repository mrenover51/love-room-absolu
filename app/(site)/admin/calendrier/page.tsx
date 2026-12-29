import { cache } from "react";
import { requireAdmin } from "@/lib/admin/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { AdminPageHeader } from "@/components/admin/admin-page-header";
import { AdminCalendar } from "@/components/admin/admin-calendar";
import { adminAvailabilityEvents } from "@/lib/calendar/admin-availability";
import { calendarHealthLabel } from "@/lib/calendar/health";
import type { CalendarPrice, SeasonalPrice, StayRules } from "@/lib/calendar/admin-calendar";

const getCalendarData=cache(async()=>{
  const db=createAdminClient(),start=new Date(),end=new Date();start.setUTCFullYear(start.getUTCFullYear()-1,0,1);end.setUTCFullYear(end.getUTCFullYear()+2,0,1);const from=start.toISOString().slice(0,10),to=end.toISOString().slice(0,10);
  const results=await Promise.all([
    db.from("calendar_effective_reservations").select("id,reference,provider,ical_uid,ical_identity_kind,check_in:effective_check_in,check_out:effective_check_out,source,status,payment_status,payment_expires_at,guest_first_name,guest_last_name,total").lt("effective_check_in",to).gt("effective_check_out",from).in("status",["confirmed","pending_payment"]),
    db.from("reservation_requests").select("id,date_arrivee,date_depart,prenom,nom,prix_calcule,statut,expires_at").lt("date_arrivee",to).gt("date_depart",from).in("statut",["new","accepted","pending_payment"]),
    db.from("blocked_dates").select("id,start_date,end_date,source,reason").lt("start_date",to).gt("end_date",from).order("start_date"),
    db.from("pricing").select("weekday,price").order("weekday"),db.from("seasonal_prices").select("id,name,start_date,end_date,price,active").order("start_date"),db.from("settings").select("key,value").in("key",["minimum_nights","maximum_nights"]),
    db.from("calendar_active_blocks").select("id,provider,ical_uid,start_date,end_date,status,object_kind,reconciliation_state").lt("start_date",to).gt("end_date",from).in("status",["confirmed","blocked"]),
    db.from("calendar_sources").select("provider,status,suspicious_snapshot,reconciliation_blocked,protected_count,last_successful_sync").in("provider",["booking","airbnb"]),
  ]);
  if(results.some(result=>result.error)) throw new Error("ADMIN_CALENDAR_READ_FAILED");
  const [{data:reservations},{data:requests},{data:blocks},{data:prices},{data:seasons},{data:settings},{data:external},{data:health}]=results;
  const events=adminAvailabilityEvents(reservations??[],external??[],blocks??[],requests??[],new Date());
  const settingValue=(key:string,fallback:number)=>{const value=settings?.find(item=>item.key===key)?.value;return typeof value==="object"&&value!==null&&"value" in value&&typeof value.value==="number"?value.value:fallback};
  return{events,health:health??[],prices:(prices??[]) as CalendarPrice[],seasons:(seasons??[]) as SeasonalPrice[],rules:{minimumNights:settingValue("minimum_nights",1),maximumNights:settingValue("maximum_nights",14)} satisfies StayRules};
});

export default async function CalendarPage(){await requireAdmin();const data=await getCalendarData();return <><AdminPageHeader eyebrow="Planning intelligent" title="Calendrier" description="Pilotez disponibilités, réservations, tarifs et règles de séjour depuis une vue unique."/><div className="mb-5 flex flex-wrap gap-x-5 gap-y-2 text-[11px]"><span className="text-blue-300">● Demande</span><span className="text-orange-300">● Paiement en attente</span><span className="text-green-300">● Réservation directe</span><span className="text-red-300">● Booking</span><span className="text-violet-300">● Airbnb</span><span className="text-amber-300">● Quarantaine</span><span className="text-white/60">● Fermeture technique</span><span className="text-white/50">● Bloqué</span></div><div className="mb-5 grid gap-3 sm:grid-cols-2">{data.health.map(source=><p key={source.provider} role="status" className="rounded-xl border border-white/10 bg-white/5 p-3 text-xs"><strong className="capitalize">{source.provider}</strong> · {calendarHealthLabel(source)}<br/>Dernière synchronisation saine : {source.last_successful_sync?new Date(source.last_successful_sync).toLocaleString("fr-FR"):"Jamais"}</p>)}</div><AdminCalendar {...data}/></>}
