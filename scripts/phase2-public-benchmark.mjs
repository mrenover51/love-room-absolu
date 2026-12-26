import {readFileSync,writeFileSync} from 'node:fs';
import ts from 'typescript';
const results=[];
for(let run=0;run<7;run++)for(const mode of ['before','after']){
let api=0,sql=0;const fake=async()=>{api++;sql+=5;await Promise.resolve();return Response.json({minimumNights:1,extras:Array.from({length:8},(_,i)=>({key:String(i),amount:1000}))})};
const e={};new Function('exports','fetch',ts.transpileModule(readFileSync('lib/public/fetch.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(e,fake);
const cpu=process.cpuUsage(),start=performance.now();for(let i=0;i<100;i++)await Promise.all(Array.from({length:5},async()=>{const r=await(mode==='before'?fake():e.publicFetch('/api/pricing'));return r.json()}));const used=process.cpuUsage(cpu);results.push({run,mode,batches:100,consumersPerBatch:5,apiCalls:api,simulatedSqlReads:sql,wallMs:performance.now()-start,cpuMs:(used.user+used.system)/1000});}
writeFileSync('reports/phase2/public-benchmark.json',JSON.stringify({node:process.version,fixture:'Anonymous public config; mocked handler counts five reads, no network/SQL. Response clone cost included.',results},null,2));console.log(JSON.stringify(results));
