// Offline preparation from an integrity-verified local source capture. No DB client.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {lex} from './postgres-dump-statements.mjs';
import {auditLineEndingSafety,buildIcalLedgerGuard} from './ical-ledger-integrity.mjs';
const [captureDir,output]=process.argv.slice(2);
if(!captureDir||!output)throw Error('Usage: VERIFIED_CAPTURE_DIRECTORY NEW_OUTPUT_DIRECTORY');
const read=f=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(f)).replace(/^\uFEFF/,''));
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const q=s=>`'${String(s).replaceAll("'","''")}'`;
const sourceFile=path.join(captureDir,'source-capture.json'),source=read(sourceFile),proof=read(path.join(captureDir,'source-integrity-proof.json'));
if(!proof.integrityVerified||hash(fs.readFileSync(sourceFile))!==proof.sha256||source.metadata.readOnly!=='on'||source.metadata.isolation!=='repeatable read')throw Error('Unverified capture');
if(source.functions.length!==7||source.migrationHistory.latestRecordedVersion!=='202609170045'||source.migrationHistory.versions045to050.length!==1||source.plannedObjects.actionsTablePresent||source.plannedObjects.snapshotTablePresent||source.plannedObjects.newColumns.length)throw Error('Unexpected source state: requires a separate transition');
if(process.argv.includes('--finalize')){
 const corrected=process.argv.includes('--booking-corrected');
 const finalOutput=corrected?path.join(output,'booking-confirmed'):output;
 if(corrected&&proof.sha256!=='d02f0ada55e39a534af6fdaa8c91789b929c6df809350b1edfd57e202eef1d37')throw Error('Owner confirmation belongs to a different capture');
 if(corrected)fs.mkdirSync(finalOutput,{recursive:false});
 const manifest=read(path.join(output,'manifest.json'));
 for(const m of manifest.newVersions)if(hash(fs.readFileSync(m.file,'utf8').replaceAll('\r',''))!==m.canonicalSha256)throw Error('Qualified migration changed');
 if(manifest.capturePayloadSha256!==proof.sha256)throw Error('Transition/capture mismatch');
 const release=crypto.randomUUID();
 const expected={reservations:source.reservations,blocks:source.blocks,sources:source.sources};
 const financialClear=corrected&&process.argv.includes('--financial-clear');
 const evidence={bookingNoOtherStayT1:corrected,bookingStayVerified:corrected,jan23Voluntary:corrected,feb13Inactive:corrected,currentExtranetsChecked:corrected,
  airbnbJan23FinancialClear:financialClear,airbnbFeb13FinancialClear:financialClear,
  booking:corrected?'owner-confirmation-booking-t1-2026-12-28':'REQUIRED_BOOKING_PROOF',
  bookingJan7:corrected?'owner-confirmation-booking-real-jan7-2026-12-28':'REQUIRED_BOOKING_STAY_PROOF',bookingJan7Reference:'',
  bookingJan7Start:'2027-01-07',bookingJan7End:'2027-01-08',
  airbnbJan23:corrected?'owner-confirmation-voluntary-jan23-2026-12-28':'REQUIRED_VOLUNTARY_CLOSURE_PROOF',
  airbnbFeb13:corrected?'owner-confirmation-inactive-feb13-2026-12-28':'REQUIRED_INACTIVE_AIRBNB_PROOF'};
 // This acceptance is limited to the exact qualified LF source and uniform CRLF.
 // Refuse to extend it to a migration with multiline literal data.
 const transition=fs.readFileSync(path.join(output,'transition-rehearsal.sql'),'utf8').replaceAll('\r','');
 for(const m of manifest.newVersions){const parts=transition.split(`$executed_${m.version}$`);if(parts.length!==3||hash(parts[1])!==m.executedBodySha256)throw Error('Qualified ledger body changed');auditLineEndingSafety(parts[1]);}
 const ledgerGuard=buildIcalLedgerGuard(manifest.newVersions);
 const template=fs.readFileSync('supabase/manual/ical-final-quarter.sql','utf8').replaceAll('\r','');
 const replacements={'__LEDGER_GUARD__':ledgerGuard,'__AIRBNB_HELPERS__':fs.readFileSync('supabase/manual/ical-airbnb-reviewed-pair-functions.sql','utf8'),
  '__QUARTER_HELPERS__':fs.readFileSync('supabase/manual/ical-final-quarter-functions.sql','utf8'),'__CAPTURE_SHA256__':proof.sha256};
 let common=template;for(const [token,value]of Object.entries(replacements)){if(common.split(token).length!==2)throw Error('Template marker mismatch '+token);common=common.replace(token,()=>value);}
 const apply=`select pg_temp.finish_ical_quarter(${q(release)},'REQUIRED_OWNER_UUID'::uuid,${q(JSON.stringify(expected))}::jsonb,${q(JSON.stringify(evidence))}::jsonb,'REQUIRED_OWNER_NOTE_AT_LEAST_40_CHARACTERS') as release_receipt;`;
 const undo=`select pg_temp.undo_ical_quarter(${q(release)},'REQUIRED_OWNER_UUID'::uuid,'REQUIRED_OWNER_INVERSE_NOTE_AT_LEAST_40_CHARACTERS') as inverse_receipt;`;
 const files=[];
 for(const [name,action]of [['apply-final-quarter.sql',apply],['undo-final-quarter.sql',undo]]){
  const content=common.replace('__ACTION__',()=>action);fs.writeFileSync(path.join(finalOutput,name),content,{flag:'wx'});files.push({path:name,sha256:hash(content)});
 }
 const rehearsal=fs.readFileSync(path.join(output,'transition-rehearsal.sql'),'utf8').replaceAll('\r','');
 if(!rehearsal.endsWith('rollback;\n'))throw Error('Only the qualified transaction is accepted');
 const migrationGate="do $authorization$ begin if '__AUTHORIZATION__'<>'AUTHORIZE_MIGRATIONS_050_051_052' then raise exception 'EXPLICIT_MIGRATION_AUTHORIZATION_REQUIRED';end if;end $authorization$;\n";
 const editor=(rehearsal.slice(0,-10)+'commit;\n').replace('begin;\n',()=> 'begin;\n'+migrationGate);
 fs.writeFileSync(path.join(finalOutput,'migration-sql-editor.sql'),editor,{flag:'wx'});files.push({path:'migration-sql-editor.sql',sha256:hash(editor)});
 fs.writeFileSync(path.join(finalOutput,'final-quarter-manifest.json'),JSON.stringify({preparedOnly:true,productionExecuted:false,releaseId:release,sourcePayloadSha256:proof.sha256,expectedCaptureValuesUnchanged:true,requiresExplicitOwnerAuthorization:true,realStayProvider:'booking',commercialReferenceRequired:false,airbnbFinancialClear:financialClear,supersedes:corrected?'../final-quarter-manifest.json':null,quarterFunctionsSha256:hash(fs.readFileSync('supabase/manual/ical-final-quarter-functions.sql')),files},null,2),{flag:'wx'});
 console.log(JSON.stringify({finalPackage:finalOutput,releaseId:release,productionExecuted:false,authorizationGateClosed:true,airbnbFinancialClear:financialClear,files}));
 process.exit(0);
}
const versions=['202612260050_durable_ical_reconciliation','202612280051_shared_ical_fetch_budget','202612280052_scoped_calendar_ranges'];
const migrations=versions.map(name=>{
 const file=`supabase/migrations/${name}.sql`,canonical=fs.readFileSync(file,'utf8').replaceAll('\r','');
 const spans=[];let statement=[];
 for(const t of lex(canonical)){statement.push(t);if(t.kind==='punctuation'&&t.value===';'){
  if(statement.length===2&&['begin','commit'].includes(statement[0].value))spans.push([statement[0].start,t.end,statement[0].value]);statement=[];
 }}
 if(spans.length!==2||spans[0][2]!=='begin'||spans[1][2]!=='commit')throw Error('Unexpected transaction structure: '+file);
 const body=canonical.slice(0,spans[0][0])+canonical.slice(spans[0][1],spans[1][0])+canonical.slice(spans[1][1]);
 return {file,name,version:name.slice(0,12),canonical,body,canonicalSha256:hash(canonical),executedBodySha256:hash(body)};
});
const aclSort=a=>[...a].sort((a,b)=>Buffer.compare(Buffer.from([a.grantor,a.grantee,a.privilege,String(a.grantable)].join('\0')),Buffer.from([b.grantor,b.grantee,b.privilege,String(b.grantable)].join('\0'))));
let guard=`do $guard$\nbegin\n if current_user<>'postgres' or current_database()<>'postgres' then raise exception 'TRANSITION_WRONG_ROLE_OR_DATABASE';end if;\n if (select max(version) from supabase_migrations.schema_migrations)<>${q(source.migrationHistory.latestRecordedVersion)} then raise exception 'LEDGER_ADVANCED_REVIEW_REQUIRED';end if;\n`;
for(const h of source.migrationHistory.versions045to050)guard+=` if not exists(select 1 from supabase_migrations.schema_migrations where version=${q(h.version)} and name=${q(h.name)} and encode(sha256(convert_to(coalesce(to_jsonb(statements)::text,'null'),'UTF8')),'hex')=${q(h.statementsSha256)}) then raise exception 'CAPTURED_LEDGER_CHANGED';end if;\n`;
for(const f of source.functions){
 guard+=` if (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname=${q(f.schema)} and p.proname=${q(f.name)} and pg_get_function_identity_arguments(p.oid)=${q(f.arguments)} and pg_get_userbyid(p.proowner)=${q(f.owner)} and p.prosecdef=${f.securityDefiner} and to_jsonb(p.proconfig)=${q(JSON.stringify(f.configuration))}::jsonb and encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex')=${q(hash(f.definition))} and (select coalesce(jsonb_agg(jsonb_build_object('grantor',pg_get_userbyid(a.grantor),'grantee',case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee)end,'privilege',a.privilege_type,'grantable',a.is_grantable) order by pg_get_userbyid(a.grantor) collate "C",(case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee)end) collate "C",a.privilege_type,a.is_grantable),'[]'::jsonb) from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner)))a)=${q(JSON.stringify(aclSort(f.effectiveAcl)))}::jsonb)<>1 then raise exception 'CAPTURED_FUNCTION_CHANGED_${f.name}';end if;\n`;
}
for(const name of ['calendar_reconciliation_actions','calendar_snapshot_observations','calendar_fetch_budget','calendar_scoped_reviews','calendar_scoped_revocations','calendar_effective_reservations'])guard+=` if to_regclass('public.${name}') is not null then raise exception 'NEW_OBJECT_ALREADY_PRESENT_${name}';end if;\n`;
guard+='end $guard$;\n';
guard+="do $$begin if not has_schema_privilege(current_user,'public','CREATE') then raise exception 'PUBLIC_CREATE_PRIVILEGE_REQUIRED';end if;end $$;\n";
const tables=[['reservations',['ical_identity_kind'],'id'],['calendar_blocks',['reconciliation_state'],'id'],['calendar_sources',['reconciliation_baseline_fingerprint','reconciliation_baseline_at','reconciliation_baseline_by'],'provider'],['calendar_missing_observations',['observation_day','source_fingerprint','resolved_at','resolution'],'provider,ical_uid'],['blocked_dates',[],'id'],['reservation_requests',[],'id'],['reservation_options',[],'id'],['reservation_communications',[],'id'],['email_logs',[],'id']];
const expression=`encode(sha256(convert_to(jsonb_build_object(${tables.map(([t,omit,order])=>`${q(t)},(select coalesce(jsonb_agg(to_jsonb(r)${omit.map(k=>'-'+q(k)).join('')} order by ${order}),'[]'::jsonb) from public.${t} r)`).join(',')},'publicRanges',(select coalesce(jsonb_agg(x order by x->>'start',x->>'end'),'[]'::jsonb) from jsonb_array_elements(public.public_availability_snapshot('2027-01-01','2027-04-01')->'ranges')x))::text,'UTF8')),'hex')`;
const prefix=`-- PREPARED ONLY. One atomic transition, no historical ledger repair.\nbegin;\nset local search_path=public,extensions;set local timezone='UTC';set local datestyle='ISO,YMD';\nset local lock_timeout='5s';set local statement_timeout='55s';\nselect pg_advisory_xact_lock(hashtext('ical:airbnb'));select pg_advisory_xact_lock(hashtext('ical:booking'));select pg_advisory_xact_lock(hashtext('absolu_reservations'));\n${guard}\nselect set_config('app.ical_before',${expression},true);\nselect set_config('app.ical_ledger_before',(select coalesce(jsonb_agg(to_jsonb(m) order by version),'[]'::jsonb)::text from supabase_migrations.schema_migrations m),true);\n`;
let body=prefix;
for(const m of migrations){
 const tag=`$executed_${m.version}$`;if(m.body.includes(tag))throw Error('Unsafe SQL delimiter');
 body+=`\n-- Canonical SHA-256 ${m.canonicalSha256}\n${m.body}\ninsert into supabase_migrations.schema_migrations(version,name,statements) values(${q(m.version)},${q(m.name.slice(13))},array[${tag}${m.body}${tag}]);\n`;
}
body+=`do $after$ begin\n if current_setting('app.ical_before') is distinct from ${expression} then raise exception 'BUSINESS_STATE_OR_AVAILABILITY_CHANGED';end if;\n if current_setting('app.ical_ledger_before')::jsonb is distinct from (select coalesce(jsonb_agg(to_jsonb(m) order by version),'[]'::jsonb) from supabase_migrations.schema_migrations m where version not in(${migrations.map(m=>q(m.version)).join(',')})) then raise exception 'HISTORICAL_LEDGER_MODIFIED';end if;\n if exists(select 1 from public.calendar_scoped_reviews) or exists(select 1 from public.calendar_scoped_revocations) or exists(select 1 from public.calendar_fetch_budget) or exists(select 1 from public.calendar_reconciliation_actions) then raise exception 'MIGRATION_MUST_NOT_CREATE_BUSINESS_DECISIONS';end if;\nend $after$;\nselect 'TRANSITION_050_051_052_NO_NIGHT_RELEASE_NO_HISTORY_REPAIR' as result;\n`;
fs.mkdirSync(output,{recursive:false});
fs.writeFileSync(path.join(output,'transition-rehearsal.sql'),body+'rollback;\n',{flag:'wx'});
const authorization=`\\set ON_ERROR_STOP on\n\\if :{?migration_authorized}\n\\else\n do $$begin raise exception 'EXPLICIT_MIGRATION_AUTHORIZATION_REQUIRED';end $$;\n\\endif\nselect :'migration_authorized'='AUTHORIZE_ONLY_050_051_052' as allowed \\gset\n\\if :allowed\n\\else\n do $$begin raise exception 'INCORRECT_TRANSITION_AUTHORIZATION';end $$;\n\\endif\n`;
fs.writeFileSync(path.join(output,'transition-authorized.sql'),authorization+body+'commit;\n',{flag:'wx'});
fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify({preparedOnly:true,productionExecuted:false,capturePayloadSha256:proof.sha256,capturedAt:source.metadata.capturedAt,sourceServer:source.metadata.serverVersion,historicalEntriesInserted:[],newVersions:migrations.map(m=>({file:m.file,version:m.version,canonicalSha256:m.canonicalSha256,executedBodySha256:m.executedBodySha256})),qualifiedAgainstLiveDatabase:false},null,2),{flag:'wx'});
console.log(JSON.stringify({output,functionsGuarded:source.functions.length,newMigrations:3,historicalEntriesInserted:0,productionExecuted:false}));
