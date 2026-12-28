// Lexer for trusted local pg_dump metadata. Dollar-quoted bodies remain exact.
export function lex(text){
 const out=[];let i=0;
 while(i<text.length){
  if(/\s/.test(text[i])){i++;continue;}
  if(text.startsWith('--',i)){const e=text.indexOf('\n',i);i=e<0?text.length:e+1;continue;}
  if(text.startsWith('/*',i)){let n=1;i+=2;while(i<text.length&&n){if(text.startsWith('/*',i)){n++;i+=2;}else if(text.startsWith('*/',i)){n--;i+=2;}else i++;}if(n)throw Error('Unclosed comment');continue;}
  if(text[i]==='\\'&&(i===0||text[i-1]==='\n')){const e=text.indexOf('\n',i);i=e<0?text.length:e+1;continue;}
  const start=i,c=text[i];
  if(c==="'"||c==='"'){
   const escaped=c==="'"&&/[Ee]/.test(text[i-1]??'')&&(i<2||!/[A-Za-z0-9_]/.test(text[i-2]));
   let value='',closed=false;i++;
   while(i<text.length){
    if(escaped&&text[i]==='\\'&&i+1<text.length){value+=text.slice(i,i+2);i+=2;continue;}
    if(text[i]===c){if(text[i+1]===c){value+=c;i+=2;continue;}i++;closed=true;break;}value+=text[i++];
   }
   if(!closed)throw Error('Unclosed quote');out.push({kind:c==="'"?'string':'identifier',value,start,end:i});continue;
  }
  if(c==='$'){
   const tag=text.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/)?.[0];
   if(tag){const e=text.indexOf(tag,i+tag.length);if(e<0)throw Error('Unclosed dollar body');out.push({kind:'body',value:text.slice(i+tag.length,e),start,end:e+tag.length});i=e+tag.length;continue;}
  }
  const word=text.slice(i).match(/^[A-Za-z_][A-Za-z0-9_$]*/)?.[0];
  if(word){i+=word.length;out.push({kind:'word',value:word.toLowerCase(),start,end:i});continue;}
  out.push({kind:'punctuation',value:c,start,end:++i});
 }
 return out;
}
export function dumpGroups(sql){
 const groups=new Map();let statement=[],lastEnd=0,meta=null;
 for(const t of lex(sql)){
  statement.push(t);
  if(t.kind!=='punctuation'||t.value!==';')continue;
  const prefix=sql.slice(lastEnd,statement[0].start);
  const headers=[...prefix.matchAll(/^-- Name: (.*); Type: (.*); Schema: (.*); Owner: (.*)\r?$/gm)];
  if(headers.length){const h=headers.at(-1);meta={name:h[1],type:h[2],schema:h[3],owner:h[4].trim()};}
  if(meta){
   // A default ACL is identified by its creating ROLE as well as schema/type.
   const key=JSON.stringify([meta.schema,meta.type,meta.name,...(meta.type==='DEFAULT ACL'?[meta.owner]:[])]);
   if(!groups.has(key))groups.set(key,{...meta,statements:[]});
   const group=groups.get(key);if(group.owner!==meta.owner)throw Error('Conflicting dump ownership headers: '+key+' / '+JSON.stringify([group.owner,meta.owner]));
   group.statements.push(statement.map(x=>[x.kind,x.value]));
  }
  statement=[];lastEnd=t.end;
 }
 return groups;
}
