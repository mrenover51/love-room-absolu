import { NextResponse } from "next/server";
import { z } from "zod";
import { rejectCrossSite } from "@/lib/security/request";
import { conciergeAnswer } from "@/lib/assistant/concierge";
import { createAdminClient } from "@/lib/supabase/admin";
const schema=z.object({query:z.string().trim().min(2).max(500),sessionId:z.uuid(),context:z.object({occasion:z.enum(["anniversaire","saint-valentin","demande-en-mariage","lune-de-miel"]).optional(),checkIn:z.iso.date().optional(),checkOut:z.iso.date().optional(),preferences:z.array(z.string().max(60)).max(10).optional()}).optional()});
import { allowAssistantRequest, readBoundedJson } from "@/lib/security/assistant-guard";
export const dynamic = "force-dynamic";
export const maxDuration = 15;
async function guard(request: Request) {
  try {
    if (!await allowAssistantRequest(request)) return NextResponse.json({error:"Trop de demandes."},{status:429,headers:{"Retry-After":"60","Cache-Control":"private, no-store"}});
  } catch { return NextResponse.json({error:"Le concierge est temporairement indisponible."},{status:503,headers:{"Cache-Control":"no-store"}}); }
}
export async function POST(request:Request){
  if(rejectCrossSite(request))return NextResponse.json({error:"Origine refusée."},{status:403});
  const rejected=await guard(request);if(rejected)return rejected;
  let body: unknown;
  try { body=await readBoundedJson(request); } catch(error) { return NextResponse.json({error:"Question invalide."},{status:error instanceof Error && error.message==="BODY_TOO_LARGE"?413:400,headers:{"Cache-Control":"no-store"}}); }
  const parsed=schema.safeParse(body);if(!parsed.success)return NextResponse.json({error:"Question invalide."},{status:400});
  try{const result=await conciergeAnswer(parsed.data.query,parsed.data.context);try{const db=createAdminClient();await db.from("concierge_sessions").upsert({id:parsed.data.sessionId,occasion:result.occasion??null,preferences:{items:parsed.data.context?.preferences??[]},last_seen_at:new Date().toISOString()},{onConflict:"id"});await db.from("concierge_messages").insert([{session_id:parsed.data.sessionId,role:"user",content:parsed.data.query,intent:result.intent},{session_id:parsed.data.sessionId,role:"assistant",content:result.answer,intent:result.intent}]);}catch{console.error("concierge_memory_unavailable");}return NextResponse.json(result,{headers:{"cache-control":"no-store"}});}catch(error){console.error("concierge_failed",{code:error instanceof Error?error.message.slice(0,80):"UNKNOWN"});return NextResponse.json({error:"Le concierge est temporairement indisponible."},{status:503});}
}
export async function GET(request:Request){if(rejectCrossSite(request))return NextResponse.json({messages:[]},{status:403,headers:{"Cache-Control":"private, no-store"}});const rejected=await guard(request);if(rejected)return rejected;const id=z.uuid().safeParse(new URL(request.url).searchParams.get("session"));if(!id.success)return NextResponse.json({messages:[]},{headers:{"Cache-Control":"private, no-store"}});try{const{data}=await createAdminClient().from("concierge_messages").select("id,role,content,created_at").eq("session_id",id.data).order("created_at").limit(30);return NextResponse.json({messages:data??[]},{headers:{"cache-control":"private, no-store"}})}catch{return NextResponse.json({messages:[]},{headers:{"Cache-Control":"private, no-store"}})}}
