import assert from "node:assert/strict";
import {readFileSync,writeFileSync} from "node:fs";
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const manifest=read(".next/prerender-manifest.json"),paths=read(".next/app-path-routes-manifest.json"),baseline=read("reports/final-baseline.json");
const urls=Object.entries(manifest.routes).map(([url,value])=>({url,source:value.srcRoute??url,revalidate:value.initialRevalidateSeconds,expire:value.initialExpireSeconds??null}));
const missing=baseline.routes.filter(({route})=>!manifest.routes[route]);assert.deepEqual(missing,[]);
const routes=Object.values(paths).map(route=>{
 const children=urls.filter(item=>item.source===route);
 const direct=manifest.routes[route];
 return{route,rendering:direct?"static":children.length||manifest.dynamicRoutes[route]?"SSG":"dynamic",prerenderedUrls:children.length,ttls:[...new Set(children.map(item=>item.revalidate))]};
}).sort((a,b)=>a.route.localeCompare(b.route));
const summary={next:read("node_modules/next/package.json").version,baseline:baseline.prerenderedUrls,prerenderedUrls:urls.length,missing,
 routePatterns:routes.length,classification:routes.reduce((a,r)=>(a[r.rendering]=(a[r.rendering]??0)+1,a),{}),
 ttl:urls.reduce((a,r)=>(a[String(r.revalidate)]=(a[String(r.revalidate)]??0)+1,a),{}),routes,urls};
writeFileSync("reports/final-build-summary.json",JSON.stringify(summary,null,2)+"\n");
console.log(JSON.stringify({...summary,routes:undefined,urls:undefined}));
