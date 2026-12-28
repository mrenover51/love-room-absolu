import fs from 'node:fs';
import crypto from 'node:crypto';
import {lex} from './postgres-dump-statements.mjs';
const source=fs.readFileSync('supabase/migrations/202612260050_durable_ical_reconciliation.sql','utf8').replace(/\r\n/g,'\n');
const start=source.indexOf('create or replace function public.sync_external_calendar('),tokens=lex(source.slice(start));
const body=tokens.find(t=>t.kind==='body');const end=tokens.find(t=>t.kind==='punctuation'&&t.value===';'&&t.start>=body.end);
let definition=source.slice(start,start+end.end);
const replaceOnce=(from,to)=>{if(definition.split(from).length!==2)throw Error('Patch anchor differs');definition=definition.replace(from,()=>to);};
replaceOnce('  v_event jsonb;','  v_event jsonb;\n  v_owner_decision text;\n  v_owner_conflicts integer := 0;');
replaceOnce("      and r.source::text<>p_provider) then", "      and r.source::text<>p_provider) and not exists(select 1 from public.calendar_active_owner_reviews(p_provider,v_uid)) then");
replaceOnce("    insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)\n      select p_provider,v_uid,b.id,'provider_block_update',",
 "    -- Owner decisions must run before either block or reservation UPSERT.\n    v_owner_decision:=public.guard_calendar_owner_decision(p_provider,v_event,v_url_fingerprint,p_synced_at);\n    if v_owner_decision<>'none' then\n      if v_owner_decision='conflict' then v_owner_conflicts:=v_owner_conflicts+1;v_conflicts:=v_conflicts+1;end if;\n      continue;\n    end if;\n\n    insert into public.calendar_reconciliation_actions(provider,ical_uid,object_id,action,before_state,evidence)\n      select p_provider,v_uid,b.id,'provider_block_update',");
replaceOnce('  v_suspicious := v_protected>0 or v_active_events=0 or exists(', '  v_protected:=v_protected+v_owner_conflicts;\n  v_suspicious := v_protected>0 or v_active_events=0 or exists(');
replaceOnce("  v_decision := case when v_customer_missing>0 then 'manual_customer_review_required'", "  v_decision := case when v_owner_conflicts>0 then 'owner_decision_conflict'\n    when v_customer_missing>0 then 'manual_customer_review_required'");
replaceOnce("      last_error = case when v_suspicious then 'ICAL_SUSPICIOUS_SNAPSHOT_PROTECTED' else null end,", "      last_error = case when v_owner_conflicts>0 then 'ICAL_OWNER_DECISION_CONFLICT' when v_suspicious then 'ICAL_SUSPICIOUS_SNAPSHOT_PROTECTED' else null end,");
const oldHash=crypto.createHash('sha256').update(body.value).digest('hex');
const gate=`do $guard$ begin\n if not exists(select 1 from pg_proc where oid='public.sync_external_calendar(text,jsonb,timestamptz)'::regprocedure and prosecdef and encode(sha256(convert_to(replace(prosrc,chr(13)||chr(10),chr(10)),'UTF8')),'hex')='${oldHash}') then raise exception 'OWNER_DECISION_SYNC_SOURCE_CHANGED';end if;\nend $guard$;\n`;
const sql='-- Additive owner-decision enforcement. No business data backfill.\nbegin;\n'+gate+fs.readFileSync('supabase/manual/ical-owner-decisions-core.sql','utf8').replace(/\r\n/g,'\n')+'\n'+definition+"\nrevoke all on function public.sync_external_calendar(text,jsonb,timestamptz)from public,anon,authenticated;\ngrant execute on function public.sync_external_calendar(text,jsonb,timestamptz)to service_role;\ncommit;\n";
const output='supabase/migrations/202612280053_durable_owner_ical_decisions.sql';fs.writeFileSync(output,sql,{flag:process.argv.includes('--update-unpublished')?'w':'wx'});console.log(JSON.stringify({output,previousSyncBodySha256:oldHash,sha256:crypto.createHash('sha256').update(sql).digest('hex')}));
