import type { CalendarEvent } from "./admin-calendar";

type Reservation = {id:string; reference:string; provider:string; ical_uid:string|null; ical_identity_kind?:string; check_in:string; check_out:string; source:string; status:string; payment_status:string; payment_expires_at:string|null; guest_first_name:string; guest_last_name:string; total:number};
type Block = {id:string; provider:string; ical_uid:string; start_date:string; end_date:string; status:string; object_kind:string; reconciliation_state:string};
type ManualBlock = {id:string; start_date:string; end_date:string; source:string; reason:string|null};
type Request = {id:string; date_arrivee:string; date_depart:string; prenom:string; nom:string; prix_calcule:number; statut:string; expires_at:string|null};

// Membership matches public_availability_snapshot: confirmed reservations,
// unexpired payment holds, all blocked_dates and active external blocks.
export function adminAvailabilityEvents(reservations:Reservation[], blocks:Block[], manual:ManualBlock[], requests:Request[], now:Date):CalendarEvent[] {
  const timestamp=now.toISOString();
  const active=reservations.filter(r=>r.status==="confirmed" || r.status==="pending_payment" && Boolean(r.payment_expires_at && r.payment_expires_at>timestamp));
  const technical=new Set(blocks.filter(b=>b.object_kind==="technical_block").map(b=>`${b.provider}:${b.ical_uid}`));
  return [
    ...active.map(r=>{
      const external=["booking","airbnb"].includes(r.provider);
      const legacy=external && r.ical_identity_kind!=="reservation" && technical.has(`${r.provider}:${r.ical_uid}`);
      return {id:r.id,start:r.check_in,end:r.check_out,label:legacy?`Ancienne ligne technique à vérifier · ${r.provider}`:r.reference,source:legacy?"quarantine":external?r.provider:r.status==="pending_payment"?"payment":"direct",kind:"reservation" as const,status:r.status,paymentStatus:r.payment_status,guest:`${r.guest_first_name} ${r.guest_last_name}`,total:r.total,blocking:true};
    }),
    ...blocks.filter(b=>["booking","airbnb"].includes(b.provider) && ["confirmed","blocked"].includes(b.status))
      .filter(b=>!active.some(r=>r.provider===b.provider && r.ical_uid===b.ical_uid && r.check_in===b.start_date && r.check_out===b.end_date))
      .map(b=>({id:b.id,start:b.start_date,end:b.end_date,label:`${b.reconciliation_state==="quarantined" || b.object_kind==="legacy_unknown"?"Événement en quarantaine":b.object_kind==="technical_block"?"Fermeture technique":"Réservation externe"} · ${b.provider}`,source:b.reconciliation_state==="quarantined" || b.object_kind==="legacy_unknown"?"quarantine":b.object_kind==="technical_block"?`technical_${b.provider}`:b.provider,kind:"block" as const,blocking:true})),
    ...manual.map(b=>({id:b.id,start:b.start_date,end:b.end_date,label:b.reason??"Blocage manuel",source:b.source,kind:"block" as const,blocking:true})),
    ...requests.filter(r=>r.statut!=="pending_payment" || Boolean(r.expires_at && r.expires_at>timestamp))
      .map(r=>({id:r.id,start:r.date_arrivee,end:r.date_depart,label:r.statut==="pending_payment"?"Paiement en attente":"Demande à valider",source:r.statut==="pending_payment"?"payment":"request",kind:"request" as const,status:r.statut,guest:`${r.prenom} ${r.nom}`,total:r.prix_calcule,blocking:r.statut==="pending_payment"})),
  ];
}
