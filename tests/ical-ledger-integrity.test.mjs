import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {lex} from '../scripts/postgres-dump-statements.mjs';
import {auditLineEndingSafety,buildIcalLedgerGuard,compareLedgerBody,extractQualifiedBodies,sha256,verifyLedgerFragments} from '../scripts/ical-ledger-integrity.mjs';
// Original qualified hashes, never derived from observed production results.
const manifest={newVersions:[
 {version:'202612260050',file:'202612260050_durable_ical_reconciliation',executedBodySha256:'4b0e54522a0ca07cdb343117a6c85fb3355b7f6fb58bebb80c0ccb7e02f04fa8'},
 {version:'202612280051',file:'202612280051_shared_ical_fetch_budget',executedBodySha256:'fa82a314492593d919d01c04630419e79f7a0eec47661cf649ec083c881a5c3f'},
 {version:'202612280052',file:'202612280052_scoped_calendar_ranges',executedBodySha256:'d99563dec05fbb8de735144d8a3e1e862f6ff5f2d35abf8ce5eed023f9b8d9d9'},
]};
const bodies=manifest.newVersions.map(m=>{
 const sql=fs.readFileSync('supabase/migrations/'+m.file+'.sql','utf8').replace(/\r\n/g,'\n');
 let current=[],spans=[];
 for(const token of lex(sql)){current.push(token);if(token.kind==='punctuation'&&token.value===';'){
  if(current.length===2&&['begin','commit'].includes(current[0].value))spans.push([current[0].start,token.end]);current=[];
 }}
 assert.equal(spans.length,2);
 return sql.slice(0,spans[0][0])+sql.slice(spans[0][1],spans[1][0])+sql.slice(spans[1][1]);
});
const qualified=extractQualifiedBodies(manifest.newVersions.map((m,i)=>`$executed_${m.version}$${bodies[i]}$executed_${m.version}$`).join('\n'),manifest);
const rows=qualified.flatMap(m=>{
 const raw=Buffer.from(m.body.replace(/\n/g,'\r\n'),'utf8'),total=Math.ceil(raw.length/3000);
 return Array.from({length:total},(_,i)=>{const fragment=raw.subarray(i*3000,(i+1)*3000);return {version:m.version,
  fragment_index:String(i+1),fragment_count:String(total),body_bytes:String(raw.length),body_sha256:sha256(raw),
  fragment_bytes:String(fragment.length),fragment_sha256:sha256(fragment),payload_base64:fragment.toString('base64'),isolation:'repeatable read',read_only:'on'};});
});

test('all synthetic fragments, sizes, UTF-8 bytes and SHA-256 prove exact uniform CRLF representation',()=>{
 const proof=verifyLedgerFragments(rows,qualified);
 assert.equal(proof.fragments,21);assert.equal(proof.integrityVerified,true);
 assert.deepEqual(proof.results.map(r=>r.crlfPairs),[615,35,213]);
 for(const r of proof.results){assert.equal(r.rawOriginalCheckPassed,false);assert.equal(r.equivalenceVerified,true);assert.equal(r.normalizedLfSha256,r.expectedLfSha256);}
 assert.equal(proof.results.reduce((n,r)=>n+r.lineEndingSafety.programBodies,0),14);
});

test('fragment verification rejects missing, reordered, duplicate, corrupt and non-read-only evidence',()=>{
 const copy=()=>structuredClone(rows);
 const missing=copy();missing.splice(2,1);assert.throws(()=>verifyLedgerFragments(missing,qualified));
 const swapped=copy();[swapped[0],swapped[1]]=[swapped[1],swapped[0]];assert.throws(()=>verifyLedgerFragments(swapped,qualified));
 const duplicate=copy();duplicate.splice(2,0,duplicate[1]);assert.throws(()=>verifyLedgerFragments(duplicate,qualified));
 for(const [key,value]of [['payload_base64','!!!!'],['fragment_bytes','1'],['fragment_sha256','0'.repeat(64)],['read_only','off'],['isolation','read committed']]){
  const bad=copy();bad[0][key]=value;assert.throws(()=>verifyLedgerFragments(bad,qualified),key);
 }
});

test('semantic review rejects multiline literals, identifiers and unreviewed dollar values',()=>{
 assert.throws(()=>auditLineEndingSafety("select 'a\nb';"),/literal/);
 assert.throws(()=>auditLineEndingSafety('select "a\nb";'),/literal/);
 assert.throws(()=>auditLineEndingSafety('select $$a\nb$$;'),/not a qualified/);
 assert.throws(()=>auditLineEndingSafety("create function f()returns text language sql as $$select 'a\nb'$$;"),/literal/);
 assert.throws(()=>compareLedgerBody(Buffer.from([0xff]),qualified[0]));
});

test('PostgreSQL guard accepts only the pinned LF or uniform CRLF text and preserves every expected hash',async t=>{
 const db=new PGlite(),guard=buildIcalLedgerGuard(manifest.newVersions);
 await db.exec('create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key,statements text[]);');
 const run=async(change,accept)=>{
  await db.exec('begin');
  try{
   for(const m of qualified)await db.query('insert into supabase_migrations.schema_migrations values($1,array[$2::text])',[m.version,m.body]);
   await change();
   if(accept)await db.exec(guard);else await assert.rejects(db.exec(guard),/FINAL_/);
  }finally{await db.exec('rollback');}
 };
 try{
  await t.test('original LF passes',()=>run(async()=>{},true));
  await t.test('uniform CRLF passes and raw storage remains unchanged',()=>run(async()=>{
   for(const m of qualified){const raw=m.body.replace(/\n/g,'\r\n');await db.query('update supabase_migrations.schema_migrations set statements=array[$2::text]where version=$1',[m.version,raw]);
    const stored=(await db.query('select statements[1]as body from supabase_migrations.schema_migrations where version=$1',[m.version])).rows[0].body;assert.equal(stored,raw);}
  },true));
  await t.test('verified reconstructed bytes pass without replacing expected hashes',()=>run(async()=>{
   const captured=process.env.ICAL_LEDGER_EVIDENCE_DIRECTORY
    ?JSON.parse(fs.readFileSync(process.env.ICAL_LEDGER_EVIDENCE_DIRECTORY+'/ledger-bodies-rows.json','utf8')):rows;
   for(const b of verifyLedgerFragments(captured,qualified).bodies)await db.query('update supabase_migrations.schema_migrations set statements=array[$2::text]where version=$1',[b.version,new TextDecoder('utf-8',{fatal:true}).decode(b.raw)]);
  },true));
  const mutations={
   content:m=>m.body.replace('public.','changed.'),
   whitespace:m=>m.body+' ',
   bom:m=>'\uFEFF'+m.body,
   mixed:m=>m.body.replace(/\n/,'\r\n'),
   loneCR:m=>m.body+'\r',
  };
  for(const [name,mutate]of Object.entries(mutations))await t.test(name+' is rejected',()=>run(async()=>{
   await db.query('update supabase_migrations.schema_migrations set statements=array[$2::text]where version=$1',[qualified[0].version,mutate(qualified[0])]);
  },false));
  await t.test('missing migration is rejected',()=>run(()=>db.exec("delete from supabase_migrations.schema_migrations where version='202612260050'"),false));
  await t.test('additional statement is rejected',()=>run(()=>db.exec("update supabase_migrations.schema_migrations set statements=array_append(statements,'select 1')where version='202612260050'"),false));
  await t.test('advanced schema is rejected',()=>run(()=>db.exec("insert into supabase_migrations.schema_migrations values('202612280053',array['select 1'])"),false));
  for(const m of manifest.newVersions)assert.ok(guard.includes(m.executedBodySha256));
  assert.equal(sha256(qualified[0].body),manifest.newVersions[0].executedBodySha256);
 }finally{await db.close();}
});
