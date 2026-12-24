import { readFileSync, readdirSync, openSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
// Empty all dotenv keys in child processes, without exposing their values.
const env={...process.env,NEXT_TELEMETRY_DISABLED:'1'};
for(const f of readdirSync('.').filter(f=>/^\.env(?:\.|$)/.test(f))) for(const m of readFileSync(f,'utf8').matchAll(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)) env[m[1]]='';
for(const k of Object.keys(env))if(/SUPABASE|STRIPE|RESEND|UPSTASH|ICAL|MONITORING|CRON_SECRET|VERCEL/.test(k))env[k]='';
env.NEXT_TELEMETRY_DISABLED='1';
const [label,...args]=process.argv.slice(2);
const fd=openSync(`reports/phase2/${label}.log`,'w');
const child=spawn(process.execPath,args,{env,windowsHide:true,stdio:['ignore',fd,fd]});
child.on('error',e=>{console.error(e.message);process.exitCode=1;closeSync(fd)});
child.on('exit',code=>{closeSync(fd);console.log(`${label}: exit ${code}`);process.exitCode=code??1});
