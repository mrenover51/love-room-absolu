-- Preserve the transaction lock and all local/external overlap guards.
-- Rollback: restore confirm_reservation from 202609100041.
-- Recheck availability atomically at payment confirmation while excluding the reservation itself.
begin;
create or replace function public.confirm_reservation(p_reservation_id uuid,p_session_id text,p_payment_intent_id text)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_reservation public.reservations%rowtype; v_conflict record;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  select * into v_reservation from public.reservations where id=p_reservation_id for update;
  if not found or v_reservation.status <> 'pending_payment' then return false; end if;
  if p_session_id is null or btrim(p_session_id)='' or v_reservation.stripe_checkout_session is distinct from p_session_id then raise exception 'STRIPE_SESSION_MISMATCH'; end if;
  select 'reservation'::text source,check_in start_date,check_out end_date into v_conflict from public.reservations
  where id<>p_reservation_id and check_in<v_reservation.check_out and check_out>v_reservation.check_in
    and (status='confirmed' or (status='pending_payment' and payment_expires_at>now())) limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.source,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  select source::text,start_date,end_date into v_conflict from public.blocked_dates
  where start_date<v_reservation.check_out and end_date>v_reservation.check_in
    and not(source='direct' and external_uid=p_reservation_id::text) limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.source,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  select provider,start_date,end_date into v_conflict from public.calendar_blocks
  where provider in('booking','airbnb') and status in('confirmed','blocked')
    and start_date<v_reservation.check_out and end_date>v_reservation.check_in limit 1;
  if found then raise exception 'DATES_UNAVAILABLE|%|%|%',v_conflict.provider,v_conflict.start_date,v_conflict.end_date using errcode='P0001'; end if;
  update public.reservations set status='confirmed',payment_status='paid',stripe_checkout_session=p_session_id,
    stripe_payment_intent=p_payment_intent_id,confirmed_at=coalesce(confirmed_at,now()),updated_at=now()
  where id=p_reservation_id and status='pending_payment';
  if found then insert into public.blocked_dates(start_date,end_date,source,external_uid,reason)
    values(v_reservation.check_in,v_reservation.check_out,'direct',p_reservation_id::text,'Réservation directe')
    on conflict(source,external_uid) do nothing;
    -- Persist the request transition and outbox in the payment transaction.
    -- A later webhook/email failure must not lose the confirmation on retry.
    update public.reservation_requests set statut='confirmed',updated_at=now()
      where id=v_reservation.approval_request_id and reservation_id=p_reservation_id
        and statut='pending_payment';
    insert into public.reservation_communications(reservation_id,type,channel,status,scheduled_for)
      values(p_reservation_id,'confirmation','email','pending',now())
      on conflict(reservation_id,type) do nothing;
    -- INSERT ... DO NOTHING changes FOUND; report the reservation transition.
    return true;
  end if;
  return false;
end $$;
revoke all on function public.confirm_reservation(uuid,text,text) from public,anon,authenticated;
grant execute on function public.confirm_reservation(uuid,text,text) to service_role;

-- Release only this booking's own mirror. Independent/manual/external blocks stay.
create or replace function public.release_inactive_direct_booking_block()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.source='direct' and new.status in ('cancelled','refunded') then
    delete from public.blocked_dates where source='direct' and external_uid=new.id::text;
  end if;
  return new;
end $$;
create trigger release_inactive_direct_booking_block
  after update of status on public.reservations
  for each row when (old.status is distinct from new.status)
  execute function public.release_inactive_direct_booking_block();
revoke all on function public.release_inactive_direct_booking_block() from public,anon,authenticated;
commit;
