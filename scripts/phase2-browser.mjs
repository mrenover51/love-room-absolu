import {createRequire} from 'node:module';
import {delimiter,join,resolve} from 'node:path';
import {existsSync,mkdirSync,writeFileSync} from 'node:fs';
const bin=process.env.PATH.split(delimiter).find(d=>existsSync(join(d,'lhci.cmd'))||existsSync(join(d,'lhci')));
if(!bin)throw new Error('Use npm exec --package=@lhci/cli@0.15.1');
const require=createRequire(resolve(bin,'../@lhci/cli/package.json'));
const lr=createRequire(require.resolve('lighthouse/package.json'));
const puppeteer=lr('puppeteer-core');
const label=process.argv[2];const out=`reports/phase2/${label}/visual`;mkdirSync(out,{recursive:true});
const browser=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--no-sandbox']});
const results=[];
try{for(const path of ['/fr','/fr/la-suite','/fr/reservation','/love-room/avize'])for(const width of [390,768,1350]){
const page=await browser.newPage();await page.setViewport({width,height:900,deviceScaleFactor:1});
const errors=[],requests=[];page.on('pageerror',e=>errors.push(e.message));
await page.setRequestInterception(true);page.on('request',req=>{const url=new URL(req.url());if(url.protocol==='data:'||url.protocol==='blob:'||url.hostname==='127.0.0.1'){if(url.pathname.startsWith('/api/'))requests.push(url.pathname);void req.continue()}else void req.abort()});
await page.goto('http://127.0.0.1:3102'+path,{waitUntil:'domcontentloaded',timeout:60000});
await page.waitForNetworkIdle({idleTime:500,timeout:10000}).catch(()=>undefined);
await new Promise(r=>setTimeout(r,1500));
await page.addStyleTag({content:'*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'});
await page.evaluate(()=>{for(const a of document.getAnimations())a.finish();for(const v of document.querySelectorAll('video'))v.pause()});
await page.screenshot({path:`${out}/${path.replaceAll('/','_')}-${width}.png`,fullPage:true});
const data=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth,title:document.title,canonical:document.querySelector('link[rel=canonical]')?.getAttribute('href'),hreflangs:[...document.querySelectorAll('link[hreflang]')].map(x=>[x.getAttribute('hreflang'),x.getAttribute('href')]),text:document.body.innerText}));
results.push({path,width,...data,errors,requests});await page.close();}
writeFileSync(`reports/phase2/${label}/browser.json`,JSON.stringify(results,null,2));console.log(JSON.stringify(results.map(({path,width,overflow,errors,requests})=>({path,width,overflow,errors,requests}))));}finally{await browser.close()}
