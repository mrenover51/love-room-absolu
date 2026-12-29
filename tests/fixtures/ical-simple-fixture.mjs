import crypto from 'node:crypto';
export const simpleOwner='11111111-1111-4111-8111-111111111111';
export const simpleBatch='33333333-3333-4333-8333-333333333333';
export const simpleNote='Synthetic proof of technical provenance; no financial or client obligation is modified.';
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const add=(s,n)=>new Date(Date.parse(s+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
export async function simpleFixture(db){
 await db.exec("create schema supabase_migrations;create table supabase_migrations.schema_migrations(version text primary key,name text,statements text[]);insert into supabase_migrations.schema_migrations values('202612280053','synthetic_history',array['UNCHANGED_SYNTHETIC_HISTORY']);");
 const reservations=[],blocks=[],events={booking:[],airbnb:[]};
 const row=async(sql,params=[])=>(await db.query(sql,params)).rows[0];
 await db.query('insert into auth.users(id)values($1)',[simpleOwner]);
 await db.query("insert into admin_profiles(user_id,role)values($1,'owner')",[simpleOwner]);
 for(const p of ['booking','airbnb'])await db.query("insert into calendar_sources(provider,name,import_url,enabled,status,suspicious_snapshot,reconciliation_blocked,protected_count)values($1,$1,$2,true,'ok',true,true,$3)on conflict(provider)do update set import_url=excluded.import_url,enabled=true",[p,'https://fixture.invalid/'+p,p==='booking'?115:109]);
 const block=async(p,uid,start,end,state='quarantined',kind='technical_block',target=true)=>{
  const b=await row("insert into calendar_blocks(provider,external_id,ical_uid,start_date,end_date,summary,status,object_kind,reconciliation_state)values($1,$2,$2,$3,$4,'CLOSED - Not available','confirmed',$5,$6)returning *",[p,uid,start,end,kind,state]);
  if(target)blocks.push({id:b.id,provider:p,uidSha256:sha(uid),start,end,status:b.status,kind,state,summarySha256:sha(b.summary),lastSync:b.last_sync.toISOString()});return b;
 };
 const reservation=async(p,uid,start,end)=>{
  const r=await row("insert into reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider,ical_uid)values($1,$2,$3,$4,'Synthetic','Only',$5,'0000000000',2,0,0,0,0,'eur','paid','confirmed',$6::text::public.reservation_source,$6::text,$7)returning *",['EXT-'+uid,start,end,Math.round((Date.parse(end)-Date.parse(start))/86400000),'synthetic@invalid.local',p,uid]);
  reservations.push({id:r.id,provider:p,uidSha256:sha(uid),start,end,status:r.status,kind:r.ical_identity_kind,updatedAt:r.updated_at.toISOString()});return r;
 };
 for(let i=0;i<101;i++){
  await block('booking','booking-tech-'+i,add('2027-04-01',i),add('2027-04-01',i+180));
  await block('airbnb','airbnb-tech-'+i,add('2027-09-17',i),add('2027-09-17',i+1));
 }
 const long=await reservation('booking','booking-long','2026-12-21','2027-09-17');
 await block('booking','booking-long','2026-12-21','2026-12-28','quarantined','technical_block');
 for(let i=0;i<13;i++){const start=add('2027-09-12',i),end=add(start,180),uid='booking-mirror-'+i;await reservation('booking',uid,start,end);await block('booking',uid,start,end,'quarantined','legacy_unknown');}
 for(let i=0;i<8;i++){const start=add('2027-09-09',i),end=add(start,1),uid='airbnb-mirror-'+i;await reservation('airbnb',uid,start,end);await block('airbnb',uid,start,end,'quarantined','legacy_unknown');}
 for(const [start,end]of [['2027-01-01','2027-01-04'],['2027-01-07','2027-01-08'],['2027-01-23','2027-01-24']])await db.query("insert into blocked_dates(start_date,end_date,source,reason)values($1,$2,'manual','Synthetic owner protection')",[start,end]);
 const longHash=(await row('select public.calendar_scope_state_hash(r)sha from reservations r where id=$1',[long.id])).sha;
 await db.query('select public.review_calendar_scope($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)',['44444444-4444-4444-8444-444444444444',long.id,simpleOwner,'2027-01-01','2027-04-01',longHash,simpleNote,'synthetic-t1-proof',JSON.stringify([{start:'2027-01-01',end:'2027-01-04'},{start:'2027-01-07',end:'2027-01-08'},{start:'2027-01-23',end:'2027-01-24'}])]);
 const current=[['booking','current-start','2026-12-31','2027-01-04'],['booking','current-real','2027-01-07','2027-01-08'],['booking','current-tail','2027-12-29','2028-06-28'],['booking','current-apr','2027-04-01','2027-12-28'],['airbnb','current-tail','2027-12-28','2027-12-29'],['airbnb','current-today','2026-12-28','2026-12-29']];
 for(const[p,uid,start,end]of current){await block(p,p+'-'+uid,start,end,'current');events[p].push({uid:p+'-'+uid,start,end,kind:'block',cancelled:false});}
 // Mirror the already stored newer snapshot: preserve its added occupation and extended horizon.
 await db.query("update calendar_blocks set end_date='2028-06-29'where ical_uid='booking-current-apr'");
 blocks.find(b=>b.uidSha256===sha('booking-current-apr')).end='2028-06-29';
 events.booking=events.booking.filter(e=>e.uid!=='booking-current-tail');events.booking.find(e=>e.uid==='booking-current-apr').end='2028-06-29';
 events.airbnb=events.airbnb.filter(e=>!['airbnb-current-tail','airbnb-current-today'].includes(e.uid));
 for(const [uid,start,end]of [['new-today','2026-12-29','2026-12-30'],['new-tail','2027-12-29','2027-12-30']]){await block('airbnb',uid,start,end,'current');events.airbnb.push({uid,start,end,kind:'block',cancelled:false});}
 await block('airbnb','genuine-feb','2027-02-06','2027-02-07','current','reservation',false);
 events.airbnb.push({uid:'genuine-feb',start:'2027-02-06',end:'2027-02-07',kind:'reservation',cancelled:false});
 // A manually reviewed apparent reservation must remain a voluntary closure.
 const reviewed=await row("insert into reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider,ical_uid,sync_status)values('OWNER-REVIEWED','2027-01-23','2027-01-24',1,'Synthetic','Owner','owner@example.test','0000000000',2,0,0,0,0,'eur','paid','cancelled','airbnb','airbnb','owner-jan','cancelled')returning *");
 const reviewedBlock=await row("insert into calendar_blocks(provider,ical_uid,start_date,end_date,summary,status,object_kind,reconciliation_state)values('airbnb','owner-jan','2027-01-23','2027-01-24','Reserved','cancelled','reservation','cancelled_explicit')returning *");
 await db.query("insert into calendar_reconciliation_actions(id,provider,ical_uid,object_id,action,before_state,evidence,admin_id)values($1,'airbnb','owner-jan',$2,'owner_airbnb_pair_review',$3,$4,$5)",['55555555-5555-4555-8555-555555555555',reviewed.id,{start:'2027-01-23',end:'2027-01-24',reservation:{id:reviewed.id},block:{id:reviewedBlock.id}},{kind:'voluntary_closure',proof:'synthetic-owner-evidence',sourceSha256:sha('https://fixture.invalid/airbnb')},simpleOwner]);
 events.airbnb.push({uid:'owner-jan',start:'2027-01-23',end:'2027-01-24',kind:'reservation',cancelled:false});
 const observed=new Date(Date.now()-3600000).toISOString();
 const snapshots=[];
 for(const p of ['booking','airbnb']){
  await db.query("insert into calendar_snapshot_observations(provider,observed_at,last_seen_at,observation_day,source_fingerprint,payload_fingerprint,events)values($1,$2,$2,$2::timestamptz::date,$3,$4,$5)",[p,observed,sha('https://fixture.invalid/'+p),sha(JSON.stringify(events[p])),JSON.stringify(events[p])]);
  await db.query("update calendar_sources set last_sync=$2,last_successful_sync='2026-08-09T12:00:00Z'where provider=$1",[p,observed]);
  snapshots.push({provider:p,observedAt:observed,lastSeenAt:observed,sourceSha256:sha('https://fixture.invalid/'+p),events:events[p].map(({uid,...e})=>({uidSha256:sha(uid),...e}))});
 }
 for(const [p,uid]of [...Array.from({length:101},(_,i)=>['booking','booking-tech-'+i]),...Array.from({length:101},(_,i)=>['airbnb','airbnb-tech-'+i]),...Array.from({length:13},(_,i)=>['booking','booking-mirror-'+i]),...Array.from({length:8},(_,i)=>['airbnb','airbnb-mirror-'+i]),['booking','booking-long']])await db.query("insert into calendar_missing_observations(provider,ical_uid,first_missing_at,last_missing_at,suspicious)values($1,$2,now(),now(),true)",[p,uid]);
 // Independent commercial records, deliberately excluded from the archive manifest.
 await db.query("insert into reservations(reference,check_in,check_out,nights,guest_first_name,guest_last_name,guest_email,guest_phone,guest_count,subtotal,extras_total,taxes,total,currency,payment_status,status,source,provider,ical_uid,stripe_payment_intent)values('REAL-PAID-FIXTURE','2027-04-15','2027-04-16',1,'Real','Fixture','real@example.test','0000000000',2,12000,0,0,12000,'eur','paid','confirmed','booking','booking','real-stay-fixture','pi_fixture_preserved')");
 await db.query("insert into reservation_requests(nom,prenom,email,telephone,date_arrivee,date_depart,adultes,options,prix_calcule,statut)values('Client','Fixture','request@example.test','0000000000','2027-03-05','2027-03-06',2,'{}',12000,'new')");
 return{manifest:{historicalIdentities:224,expectedBlockCount:blocks.length,horizonStart:'2026-12-28',horizonEnd:'2028-07-01',reservations,blocks,snapshots},events,observed,longId:long.id,reviewedId:reviewed.id};
}
