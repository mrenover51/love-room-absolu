import "server-only";
import { createHash } from "node:crypto";
export type MaintenanceState = { enabled: boolean; expires: number };
async function redis(command: unknown[]) {
  const url=process.env.UPSTASH_REDIS_REST_URL,token=process.env.UPSTASH_REDIS_REST_TOKEN;
  if(!url||!token) return undefined;
  const response=await fetch(url,{method:"POST",headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:JSON.stringify(command),cache:"no-store",signal:AbortSignal.timeout(1000)});
  if(!response.ok) throw new Error("MAINTENANCE_CACHE_UNAVAILABLE");
  const data=await response.json() as {result?:unknown;error?:string};
  if(data.error) throw new Error("MAINTENANCE_CACHE_UNAVAILABLE");
  return data.result;
}
const key=()=>`maintenance:v1:${createHash("sha256").update(process.env.NEXT_PUBLIC_SUPABASE_URL??process.env.SUPABASE_URL??"local").digest("hex").slice(0,20)}`;
export async function readSharedMaintenance():Promise<MaintenanceState|undefined>{
  try{
    const raw=await redis(["GET",key()]);if(typeof raw!=="string")return;
    const state=JSON.parse(raw) as MaintenanceState;
    if(typeof state.enabled==="boolean" && state.expires>Date.now() && state.expires<=Date.now()+30_000)return state;
  }catch{ /* Supabase remains authoritative on cache failure. */ }
}
export async function writeSharedMaintenance(state:MaintenanceState){
  try{await redis(["SET",key(),JSON.stringify(state),"EX",30]);}catch{}
}
export async function invalidateSharedMaintenance(){
  try{await redis(["DEL",key()]);}catch{}
}
