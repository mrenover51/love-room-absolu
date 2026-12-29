import fs from 'node:fs';
import crypto from 'node:crypto';
import {localDatabase} from '../tests/postgres-fixture.mjs';
const db=await localDatabase();
const names=['create_checkout_reservation','create_approved_checkout_reservation','confirm_reservation','public_availability_snapshot','admin_move_reservation'];
try{
 const records=(await db.query(`select proname,oid::regprocedure::text signature,pg_get_function_identity_arguments(oid) args,pg_get_functiondef(oid) def,prosrc from pg_proc where pronamespace='public'::regnamespace and proname=any($1)`,[names.concat(['sync_external_calendar','calendar_effective_reservation_ranges'])])).rows;
 const sha=s=>crypto.createHash('sha256').update(s.replaceAll('\r\n','\n')).digest('hex');
 let sql='-- Additive iCal projection. INACTIVE; no fetch and no business backfill.\n';
 for(const r of records)sql+=`do $guard$ begin if not exists(select 1 from pg_proc where oid='${r.signature}'::regprocedure and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='${sha(r.prosrc)}') then raise exception 'SIMPLE_INPUT_CHANGED_${r.proname}';end if;end $guard$;\n`;
 for(const name of ['sync_external_calendar','calendar_effective_reservation_ranges']){
  const r=records.find(r=>r.proname===name);sql+=r.def.replace('FUNCTION public.'+name+'(', 'FUNCTION public.'+name+'_legacy(')+';\n';
  sql+=`revoke all on function public.${name}_legacy(${r.args}) from public,anon,authenticated,service_role;\n`;
 }
 sql+=fs.readFileSync('supabase/manual/ical-simple-core.sql','utf8')+'\n';
 sql+=`create or replace function public.calendar_effective_reservation_ranges(r public.reservations) returns datemultirange language sql stable security definer set search_path='' as $$ select case when public.calendar_object_archived('reservation',r.id) then '{}'::datemultirange else public.calendar_effective_reservation_ranges_legacy(r) end $$;\n`;
 for(const name of names){const r=records.find(r=>r.proname===name);if(!r)throw Error('Missing function '+name);
  if(name==='admin_move_reservation'){
   let def=r.def.replace("if exists(select 1 from public.reservations where id<>p_id and check_in<p_check_out and check_out>p_check_in", "if exists(select 1 from public.calendar_effective_reservations where id<>p_id and effective_check_in<p_check_out and effective_check_out>p_check_in");
   def=def.replace("then raise exception 'DATES_UNAVAILABLE'", "or exists(select 1 from public.calendar_active_blocks where provider in('booking','airbnb') and status in('confirmed','blocked') and start_date<p_check_out and end_date>p_check_in) then raise exception 'DATES_UNAVAILABLE'");
   sql+=def+';\n';
  }else sql+=r.def.replaceAll('public.calendar_blocks','public.calendar_active_blocks')+';\n';
 }
 sql+=`create or replace function public.sync_external_calendar(p_provider text,p_events jsonb,p_synced_at timestamptz default now()) returns jsonb language plpgsql security definer set search_path='' as $$ begin
 perform pg_advisory_xact_lock(hashtext('ical:'||p_provider));perform pg_advisory_xact_lock(hashtext('absolu_reservations'));
 if public.calendar_simple_enabled() then return public.sync_simple_calendar(p_provider,p_events,p_synced_at);end if;
 return public.sync_external_calendar_legacy(p_provider,p_events,p_synced_at);end $$;\n`;
 sql+=fs.readFileSync('supabase/manual/ical-simple-operator.sql','utf8')+'\n';
 sql=sql.replaceAll('\r\n','\n').replaceAll('\uFEFF','');
 const body=sql,version='202612290054',name='simple_ical_projection';
 const prefix=`-- LOCAL PREPARED INSTALL. Execute only after final production authorization.\nbegin;\nset local lock_timeout='5s';set local statement_timeout='55s';\nselect pg_advisory_xact_lock(hashtext('ical:airbnb'));select pg_advisory_xact_lock(hashtext('ical:booking'));select pg_advisory_xact_lock(hashtext('absolu_reservations'));\nlock table supabase_migrations.schema_migrations in share row exclusive mode;\ndo $ledger$ begin if current_user<>'postgres' or (select max(version)from supabase_migrations.schema_migrations) is distinct from '202612280053' then raise exception 'SIMPLE_LEDGER_OR_ROLE_CHANGED';end if;end $ledger$;\nselect set_config('app.simple_ledger_before',(select coalesce(jsonb_agg(to_jsonb(m)order by version),'[]')::text from supabase_migrations.schema_migrations m),true);\n`;
 const suffix=`\ninsert into supabase_migrations.schema_migrations(version,name,statements)values('${version}','${name}',array[$simple_ddl$${body}$simple_ddl$]);\ndo $ledger$ begin if current_setting('app.simple_ledger_before')::jsonb is distinct from(select coalesce(jsonb_agg(to_jsonb(m)order by version),'[]')from supabase_migrations.schema_migrations m where version<>'${version}')then raise exception 'SIMPLE_HISTORICAL_LEDGER_CHANGED';end if;end $ledger$;\ncommit;\n`;
 fs.writeFileSync('supabase/manual/ical-simple-install.sql',prefix+body+suffix);
 fs.writeFileSync('reports/ical/production-1abed062/simple-new-migration.json',JSON.stringify({version,name,bodySha256:sha(body),inactive:true,oldMigrationsReplayed:0},null,2));
 fs.writeFileSync('reports/ical/production-1abed062/simple-input-functions.json',JSON.stringify(records.map(r=>({name:r.proname,args:r.args,sha256:sha(r.prosrc)})),null,2));
 console.log(JSON.stringify({generated:'supabase/manual/ical-simple-install.sql',guardedFunctions:records.length,activation:false}));
}finally{await db.close();}
