-- Apply before deploying the accompanying application. No data backfill or production execution.
-- Rollback only in controlled maintenance with public direct checkout blocked.
-- Keep a patched manual-policy application before considering removal of triggers
-- or RPCs. Evidence columns/audits must remain for live approvals. See final report.
begin;
alter table public.reservation_requests
  add column if not exists verified_at timestamptz,
  add column if not exists verified_by uuid references auth.users(id),
  add column if not exists verification_method text,
  add column if not exists verification_note text;
alter table public.reservations add column if not exists approval_request_id uuid references public.reservation_requests(id);

create or replace function public.record_reservation_verification(p_request_id uuid,p_admin_id uuid,p_method text,p_note text)
returns void language plpgsql security definer set search_path='' as $$
begin
    if not exists(select 1 from public.admin_profiles where user_id=p_admin_id and role in ('admin','owner'))
    or p_method not in ('manual','sync') or p_method is null
    or (p_method='manual' and length(trim(coalesce(p_note,'')))<20) then
    raise exception 'EXTERNAL_VERIFICATION_REQUIRED';
  end if;
  if p_method='sync' and (
    not exists(select 1 from public.calendar_sources where enabled and last_successful_sync>now()-interval '15 minutes')
    or exists(select 1 from public.calendar_sources where enabled and
      (last_successful_sync is null or last_successful_sync<now()-interval '15 minutes'
       or status<>'ok' or coalesce(suspicious_snapshot,true) or coalesce(reconciliation_blocked,true)))
  ) then raise exception 'EXTERNAL_VERIFICATION_FAILED'; end if;
  update public.reservation_requests set verified_at=now(),verified_by=p_admin_id,
    verification_method=p_method,verification_note=left(p_note,1000)
    where id=p_request_id and statut='new';
  if not found then raise exception 'RESERVATION_REQUEST_INVALID_STATUS'; end if;
  insert into public.audit_logs(admin_user_id,action,entity_type,entity_id,metadata)
    values(p_admin_id,'reservation_request.verify','reservation_request',p_request_id,
      jsonb_build_object('method',p_method,'verifiedAt',now(),'note',left(p_note,1000)));
end $$;

create or replace function public.require_reservation_approval() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_request uuid;
begin
  if new.source='direct' and new.status in ('pending_payment','confirmed') then
    if tg_op='INSERT' then
      v_request:=nullif(current_setting('app.approval_request_id',true),'')::uuid;
      new.approval_request_id:=v_request;
    else
      v_request:=new.approval_request_id;
      if old.status=new.status then return new; end if;
    end if;
    if not exists(select 1 from public.reservation_requests r where r.id=v_request
      and r.verified_at is not null and r.verified_by is not null
      and r.statut in ('accepted','pending_payment','confirmed')
      and r.date_arrivee=new.check_in and r.date_depart=new.check_out
      and lower(r.email)=lower(new.guest_email) and r.prix_calcule=new.total
      and (tg_op='INSERT' and r.verified_at>now()-interval '15 minutes'
           or tg_op='UPDATE' and r.reservation_id=new.id)) then
      raise exception 'MANUAL_APPROVAL_REQUIRED';
    end if;
  end if;
  return new;
end $$;
create trigger require_reservation_approval_insert before insert on public.reservations
for each row execute function public.require_reservation_approval();
create trigger require_reservation_approval_confirmation before update of status on public.reservations
for each row execute function public.require_reservation_approval();

create or replace function public.create_approved_checkout_reservation(p_request_id uuid,p_input jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
  perform 1 from public.reservation_requests where id=p_request_id and statut='accepted'
    and verified_at>now()-interval '15 minutes' and verified_by is not null for update;
  if not found then raise exception 'MANUAL_APPROVAL_REQUIRED'; end if;
  perform set_config('app.approval_request_id',p_request_id::text,true);
  v_id:=public.create_checkout_reservation(
    p_input->>'p_reference',(p_input->>'p_check_in')::date,(p_input->>'p_check_out')::date,
    p_input->>'p_first_name',p_input->>'p_last_name',p_input->>'p_email',p_input->>'p_phone',
    (p_input->>'p_guest_count')::integer,p_input->>'p_message',(p_input->>'p_subtotal')::integer,
    (p_input->>'p_extras_total')::integer,(p_input->>'p_taxes')::integer,(p_input->>'p_total')::integer,
    (p_input->>'p_expires_at')::timestamptz,p_input->'p_options');
  perform set_config('app.approval_request_id','',true);
  return v_id;
end $$;

create or replace function public.public_availability_snapshot(p_from date,p_to date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_ranges jsonb; v_status jsonb; v_sync timestamptz;
begin
  if p_from is null or p_to is null or p_to<=p_from or p_to-p_from>800 then
    raise exception 'INVALID_AVAILABILITY_PERIOD'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('start',s,'end',e)),'[]'::jsonb) into v_ranges from (
    select check_in s,check_out e from public.reservations where ((check_in<p_to and check_out>p_from) or (check_in<(now() at time zone 'UTC')::date+31 and check_out>(now() at time zone 'UTC')::date))
      and (status='confirmed' or status='pending_payment' and payment_expires_at>now())
    union select start_date,end_date from public.blocked_dates where ((start_date<p_to and end_date>p_from) or (start_date<(now() at time zone 'UTC')::date+31 and end_date>(now() at time zone 'UTC')::date))
    union select start_date,end_date from public.calendar_blocks where ((start_date<p_to and end_date>p_from) or (start_date<(now() at time zone 'UTC')::date+31 and end_date>(now() at time zone 'UTC')::date))
      and provider in ('booking','airbnb') and status in ('confirmed','blocked')
    union select date_arrivee,date_depart from public.reservation_requests where ((date_arrivee<p_to and date_depart>p_from) or (date_arrivee<(now() at time zone 'UTC')::date+31 and date_depart>(now() at time zone 'UTC')::date))
      and statut='pending_payment' and expires_at>now()
  ) ranges;
  select jsonb_object_agg(provider,case when not enabled then 'not_configured'
    when status='ok' and not coalesce(suspicious_snapshot,true) then 'ok' else 'error' end),
    min(last_successful_sync) filter(where enabled) into v_status,v_sync
    from public.calendar_sources where provider in ('booking','airbnb');
  return jsonb_build_object('ranges',v_ranges,'statuses',coalesce(v_status,'{}'::jsonb),'synchronizedAt',v_sync);
end $$;

revoke all on function public.record_reservation_verification(uuid,uuid,text,text),
 public.create_approved_checkout_reservation(uuid,jsonb),public.public_availability_snapshot(date,date),
 public.require_reservation_approval() from public,anon,authenticated;
grant execute on function public.record_reservation_verification(uuid,uuid,text,text),
 public.create_approved_checkout_reservation(uuid,jsonb),public.public_availability_snapshot(date,date) to service_role;
commit;