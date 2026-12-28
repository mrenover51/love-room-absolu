// Offline ledger verification. Expected hashes always come from the qualified manifest.
import crypto from 'node:crypto';
import {lex} from './postgres-dump-statements.mjs';
export const sha256=value=>crypto.createHash('sha256').update(value).digest('hex');

export function auditLineEndingSafety(sql){
 if(sql.includes('\r'))throw Error('Qualified SQL must use LF');
 let statements=[],statement=[];
 for(const token of lex(sql)){statement.push(token);if(token.kind==='punctuation'&&token.value===';'){statements.push(statement);statement=[];}}
 if(statement.length)throw Error('Incomplete qualified statement');
 let programBodies=0,literals=0;
 const literalsSafe=tokens=>{
  for(const token of tokens){
   if(['string','identifier'].includes(token.kind)){
    literals++;
    if(/[\r\n]/.test(token.value))throw Error('Line ending inside literal or identifier');
   }
  }
 };
 for(const tokens of statements){
  literalsSafe(tokens);
  for(const token of tokens.filter(t=>t.kind==='body')){
   const words=tokens.filter(t=>t.kind==='word').map(t=>t.value);
   const language=words[words.indexOf('language')+1];
   if(!(words[0]==='do'&&(!words.includes('language')||language==='plpgsql')||words[0]==='create'&&words.includes('function')&&['sql','plpgsql'].includes(language)))
    throw Error('Dollar value is not a qualified SQL/PLpgSQL program');
   const inner=lex(token.value);
   if(inner.some(t=>t.kind==='body'))throw Error('Nested dollar value needs separate semantic review');
   literalsSafe(inner);programBodies++;
  }
 }
 return {statements:statements.length,programBodies,literals,multilineLiterals:0};
}

export function extractQualifiedBodies(sql,manifest){
 return manifest.newVersions.map(m=>{
  const tag=`$executed_${m.version}$`,parts=sql.split(tag);
  if(parts.length!==3||sha256(parts[1])!==m.executedBodySha256)throw Error('Qualified body/manifest mismatch '+m.version);
  return {...m,body:parts[1],lineEndingSafety:auditLineEndingSafety(parts[1])};
 });
}

export function compareLedgerBody(raw,qualified){
 const text=new TextDecoder('utf-8',{fatal:true}).decode(raw);
 const expected=Buffer.from(qualified.body,'utf8');
 if(sha256(expected)!==qualified.executedBodySha256)throw Error('Expected hash changed');
 const identical=raw.equals(expected);
 const uniformCrlf=raw.equals(Buffer.from(qualified.body.replace(/\n/g,'\r\n'),'utf8'));
 if(!identical&&!uniformCrlf)throw Error('Unexplained ledger body divergence '+qualified.version);
 return {version:qualified.version,rawOriginalCheckPassed:identical,equivalenceVerified:true,
  representation:identical?'identical':'uniform_crlf_only',rawSha256:sha256(raw),
  expectedLfSha256:qualified.executedBodySha256,normalizedLfSha256:sha256(text.replace(/\r\n/g,'\n')),
  rawBytes:raw.length,qualifiedLfBytes:expected.length,crlfPairs:(text.match(/\r\n/g)||[]).length,
  lineEndingSafety:qualified.lineEndingSafety??auditLineEndingSafety(qualified.body)};
}

export function verifyLedgerFragments(rows,qualified){
 if(!Array.isArray(rows)||!rows.length)throw Error('Empty fragment inventory');
 const integer=s=>{if(!/^[1-9][0-9]*$/.test(String(s)))throw Error('Invalid fragment integer');return Number(s);};
 const digest=s=>{if(!/^[a-f0-9]{64}$/.test(s))throw Error('Invalid fragment hash');return s;};
 let cursor=0;const bodies=[],results=[];
 for(const expected of qualified){
  const first=rows[cursor];if(!first||first.version!==expected.version)throw Error('Missing/out-of-order migration');
  const total=integer(first.fragment_count),bytes=integer(first.body_bytes),bodyHash=digest(first.body_sha256),chunks=[];
  for(let i=1;i<=total;i++){
   const r=rows[cursor++];
   if(!r||r.version!==expected.version||integer(r.fragment_index)!==i||integer(r.fragment_count)!==total
    ||integer(r.body_bytes)!==bytes||digest(r.body_sha256)!==bodyHash)throw Error('Missing, duplicate or reordered fragment');
   if(r.isolation!=='repeatable read'||r.read_only!=='on')throw Error('Unverified read-only snapshot');
   if(typeof r.payload_base64!=='string'||!r.payload_base64.length||!/^[A-Za-z0-9+/]*={0,2}$/.test(r.payload_base64))throw Error('Invalid base64');
   const b=Buffer.from(r.payload_base64,'base64');
   if(b.toString('base64')!==r.payload_base64||b.length!==integer(r.fragment_bytes)||sha256(b)!==digest(r.fragment_sha256))throw Error('Fragment integrity failure');
   chunks.push(b);
  }
  const raw=Buffer.concat(chunks);
  if(raw.length!==bytes||sha256(raw)!==bodyHash)throw Error('Body integrity failure');
  results.push({...compareLedgerBody(raw,expected),fragments:total});bodies.push({version:expected.version,raw});
 }
 if(cursor!==rows.length)throw Error('Unexpected extra fragments');
 return {integrityVerified:true,readOnly:true,isolation:'repeatable read',fragments:rows.length,results,bodies};
}

// Only exact LF or its uniform CRLF transport representation is accepted. No trim,
// comment removal, SQL reformatting, lone CR removal, or expected-hash substitution.
export function buildIcalLedgerGuard(migrations){
 const q=s=>`'${String(s).replaceAll("'","''")}'`;
 for(const m of migrations)if(!/^\d{12}$/.test(m.version)||!/^[a-f0-9]{64}$/.test(m.executedBodySha256))throw Error('Invalid qualified manifest');
 return "do $ledger$ begin\n if (select max(version) from supabase_migrations.schema_migrations)<>'202612280052' then raise exception 'FINAL_SCHEMA_VERSION_CHANGED';end if;\n"+
  migrations.map(m=>` if not exists(select 1 from supabase_migrations.schema_migrations where version=${q(m.version)} and cardinality(statements)=1 and (encode(sha256(convert_to(statements[1],'UTF8')),'hex')=${q(m.executedBodySha256)} or (position(chr(13) in replace(statements[1],chr(13)||chr(10),''))=0 and statements[1]=replace(replace(statements[1],chr(13)||chr(10),chr(10)),chr(10),chr(13)||chr(10)) and encode(sha256(convert_to(replace(statements[1],chr(13)||chr(10),chr(10)),'UTF8')),'hex')=${q(m.executedBodySha256)}))) then raise exception 'FINAL_EXECUTED_MIGRATION_DIFFERS_${m.version}';end if;\n`).join('')+'end $ledger$;\n';
}
