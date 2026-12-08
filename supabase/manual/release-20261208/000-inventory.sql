-- READ ONLY. Run separately at the documented step.
select current_database(),current_user,version(),now();
-- STOP if any active/paying dossier has not been reconciled with Stripe.
-- No payment URLs, guest tokens, emails or external iCal URLs in exported evidence.
select r.id,r.statut,r.reservation_id,r.date_arrivee,r.date_depart,r.expires_at,
  v.status,v.payment_status,(v.stripe_checkout_session is not null) as has_stripe_session
from public.reservation_requests r left join public.reservations v on v.id=r.reservation_id
where r.statut in ('accepted','pending_payment') order by r.created_at;
select id,status,payment_status,check_in,check_out,payment_expires_at,
  (stripe_checkout_session is not null) as has_stripe_session
from public.reservations where source='direct' and status='pending_payment';
-- Historical mirrors require review; the migration performs no destructive backfill.
select b.id as block_id,r.id as reservation_id,r.status,b.start_date,b.end_date
from public.blocked_dates b join public.reservations r on b.external_uid=r.id::text
where b.source='direct' and r.source='direct' and r.status in ('cancelled','refunded');
select provider,enabled,status,last_sync,last_successful_sync,suspicious_snapshot,reconciliation_blocked,protected_count
from public.calendar_sources;
select status,count(*) from public.reservation_communications group by status;
select c.relname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('reservations','reservation_requests','reservation_communications','marketing_events','calendar_sources');
select tablename,policyname,roles,cmd,qual,with_check from pg_policies where schemaname='public'
and tablename in ('reservations','reservation_requests','reservation_communications','marketing_events','calendar_sources');
