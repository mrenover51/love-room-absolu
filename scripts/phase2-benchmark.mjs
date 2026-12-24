import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import ts from 'typescript';
const configCode=ts.transpileModule(readFileSync('lib/i18n/config.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const config={};new Function('exports',configCode)(config);
function routing(text){const e={};new Function('require','exports',ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(()=>config,e);return e;}
const old=routing(execFileSync('git',['show','HEAD:lib/i18n/routing.ts'],{encoding:'utf8'})),next=routing(readFileSync('lib/i18n/routing.ts','utf8'));
const samples=[];for(const l of config.locales)for(const route of Object.keys(old.translatedRoutes)){const section=old.localizedPath(l,route).split('/')[2]??'';samples.push([l,section]);if(old.routeForLocalizedSection(l,section)!==next.routeForLocalizedSection(l,section))throw Error('routing mismatch '+l+section)}
for(const l of config.locales)samples.push([l,'missing']);
const results=[];for(let run=0;run<7;run++)for(const [name,mod]of [['before',old],['after',next]]){const start=performance.now(),cpu=process.cpuUsage();let count=0;for(let i=0;i<5000;i++)for(const [l,s]of samples)if(mod.routeForLocalizedSection(l,s))count++;const used=process.cpuUsage(cpu);results.push({run,name,lookups:5000*samples.length,count,wallMs:performance.now()-start,cpuMs:(used.user+used.system)/1000})}
writeFileSync('reports/phase2/lookup-benchmark.json',JSON.stringify({node:process.version,samples:samples.length,results},null,2));console.log(JSON.stringify(results));
