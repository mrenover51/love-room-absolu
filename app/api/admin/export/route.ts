import { readPages } from "@/lib/supabase/pagination";
import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { z } from "zod";
async function authorized() {
  try {
    const client = await createSupabaseServerClient(),
      {
        data: { user },
      } = await client.auth.getUser();
    if (!user) return false;
    const { data } = await client
      .from("admin_profiles")
      .select("role")
      .eq("user_id", user.id)
      .maybeSingle();
    return Boolean(data && ["admin", "owner"].includes(data.role));
  } catch {
    return false;
  }
}
const safe = (value: unknown) => {
  const text = String(value ?? "").replaceAll('"', '""');
  return `"${/^[=+\-@]/.test(text) ? "'" : ""}${text}"`;
};

export async function GET(request: Request) {
 if(!(await authorized())) return NextResponse.json({error:"Accès refusé"},{status:403});
 const type=z.enum(["reservations","clients","payments","statistics","finance","backup"]).safeParse(new URL(request.url).searchParams.get("type"));
 if(!type.success)return NextResponse.json({error:"Export invalide"},{status:400});
 const db=createAdminClient(),encoder=new TextEncoder(),json=type.data==="backup";
 const year=z.coerce.number().int().min(2020).max(2100).catch(new Date().getUTCFullYear()).parse(new URL(request.url).searchParams.get("year"));
 async function* chunks(){
  if(json){
   yield JSON.stringify({version:1,exportedAt:new Date().toISOString()}).slice(0,-1)+',"data":{';
   const tables=["reservations","reservation_options","blocked_dates","pricing","options","settings","customers","seasonal_prices","promotions","promo_codes"];let firstTable=true;
   for(const table of tables){
    yield (firstTable?"":",")+JSON.stringify(table)+":[";firstTable=false;let firstRow=true;
    const key=table==="pricing"?"weekday":table==="settings"?"key":"id";
    for await(const rows of readPages((from,to)=>db.from(table).select("*").order(key).range(from,to).abortSignal(request.signal))){
     yield (firstRow?"":",")+JSON.stringify(rows).slice(1,-1);firstRow=false;
    }yield "]";
   }yield "}}";
  }else{
   const table=type.data==="clients"?"customers":"reservations";let keys:string[]|undefined;yield "\uFEFF";
   const load=(from:number,to:number)=>{
    if(type.data==="finance")return db.from("reservations").select("reference,created_at,check_in,check_out,source,status,payment_status,subtotal,extras_total,taxes,total,currency").gte("created_at",year+"-01-01").lt("created_at",(year+1)+"-01-01").in("payment_status",["paid","partially_refunded"]).order("created_at").order("id").range(from,to).abortSignal(request.signal);
    return db.from(table).select("*").order("id").range(from,to).abortSignal(request.signal);
   };
   for await(const rows of readPages(load)){
    if(!keys){keys=Object.keys(rows[0]);yield keys.join(";")+"\r\n";}
    yield rows.map(row=>keys!.map(key=>safe((row as Record<string,unknown>)[key])).join(";")).join("\r\n")+"\r\n";
   }
  }
 }
 const iterator=chunks();
 const stream=new ReadableStream<Uint8Array>({
  async pull(controller){try{if(request.signal.aborted)throw new Error("EXPORT_ABORTED");const next=await iterator.next();if(next.done)controller.close();else controller.enqueue(encoder.encode(next.value));}catch{controller.error(new Error("EXPORT_INCOMPLETE"));}},
  async cancel(){await iterator.return(undefined);},
 });
 return new Response(stream,{headers:{"content-type":json?"application/json":"text/csv; charset=utf-8","content-disposition":'attachment; filename='+ (json?"absolu-backup.json":type.data==="finance"?"absolu-finance-"+year+".csv":"absolu-"+type.data+".csv"),"cache-control":"private, no-store"}});
}
