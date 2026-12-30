import {readFile,writeFile,mkdir,access,rename,copyFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root=fileURLToPath(new URL('.',import.meta.url));
const args=process.argv.slice(2);
const getArg=(flag)=>args.includes(flag)?args[args.indexOf(flag)+1]:undefined;
const limit=getArg('--limit')===undefined?Infinity:Number(getArg('--limit'));
const artistFilter=getArg('--artist')?.toLowerCase();
const retryMissing=args.includes('--retry-missing');
if(!(limit>0)||args.includes('--help')){
 console.log('node download-covers.mjs [--limit 20] [--artist "Artist name"] [--retry-missing]');process.exit(limit>0?0:1);
}
const src=await readFile(join(root,'albums.js'),'utf8');
const library=JSON.parse(src.replace(/^window\.MUSIC_LIBRARY\s*=\s*/,'').replace(/;\s*$/,''));
const albums=Array.isArray(library)?library:library.albums;
if(!Array.isArray(albums))throw new Error('Unsupported albums.js format.');
const folder=join(root,'covers');await mkdir(folder,{recursive:true});
const statePath=join(root,'cover-download-status.json');
let state={};try{state=JSON.parse(await readFile(statePath,'utf8'));}catch(e){if(e.code!=='ENOENT')throw e}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const norm=s=>String(s??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
const exact=(a,b)=>norm(a)===norm(b)&&norm(a).length>0;
const key=a=>JSON.stringify([a.artist,a.title]);
const exists=async p=>{try{await access(p);return true}catch{return false}};
const pathFor=a=>join(folder,a.id+'.jpg');
const done=new Map();let lastRequest=0,nextAllowed=0;
const agent='PersonalMusicLibrary/1.0 (local personal cover downloader)';
const transientStatuses=new Set([408,429,500,502,503,504]);
function retryAfter(value){
 if(!value)return 0;
 const seconds=Number(value);
 if(Number.isFinite(seconds))return Math.max(0,seconds*1000);
 const date=Date.parse(value);
 return Number.isFinite(date)?Math.max(0,date-Date.now()):0;
}
async function request(url,accept){
 const service=new URL(url).hostname;
 let failure='';
 for(let n=0;n<3;n++){
  // Keep a conservative cadence, including retries and Retry-After requests.
  const delay=Math.max(lastRequest+1200,nextAllowed)-Date.now();
  if(delay>0)await sleep(delay);
  lastRequest=Date.now();
  let res;
  try{
   res=await fetch(url,{headers:{'User-Agent':agent,Accept:accept},signal:AbortSignal.timeout(30000)});
  }catch(e){
   failure=service+' — '+e.message+(e.cause?.code?' ('+e.cause.code+')':'');
  }
  if(res){
   if(!transientStatuses.has(res.status))return res;
   failure=service+' HTTP '+res.status;
   nextAllowed=Math.max(nextAllowed,Date.now()+retryAfter(res.headers.get('retry-after')));
   await res.body?.cancel().catch(()=>{});
  }
  const wait=Math.max(5000*2**n,nextAllowed-Date.now());
  nextAllowed=Math.max(nextAllowed,Date.now()+wait);
  if(n<2)console.log('  '+failure+'; retry '+(n+1)+'/2 in '+Math.ceil(wait/1000)+'s.');
 }
 throw Object.assign(new Error(failure+' after 3 attempts'),{retryable:true});
}
const quote=s=>'"'+s.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
async function lookup(a){
 const query='releasegroup:'+quote(a.title)+' AND artist:'+quote(a.artist);
 const url='https://musicbrainz.org/ws/2/release-group?'+new URLSearchParams({query,fmt:'json',limit:'15'});
 const resp=await request(url,'application/json');
 if(!resp.ok)throw Error('MusicBrainz HTTP '+resp.status);
 const body=await resp.json();
 const groups=(body['release-groups']||[]).filter(g=>exact(g.title,a.title)&&(
 exact((g['artist-credit']||[]).map(c=>(c.name||c.artist?.name||'')+(c.joinphrase||'')).join(''),a.artist)||
 ((g['artist-credit']||[]).length===1&&exact(g['artist-credit'][0]?.artist?.name,a.artist))
 ));
 if(!groups.length)return {status:'no match'};
 for(const g of groups.slice(0,3)){
  const image=await request('https://coverartarchive.org/release-group/'+g.id+'/front-500','image/*');
  if(image.status===404){await image.body?.cancel();continue}
  if(!image.ok)throw Error('Cover Art Archive HTTP '+image.status);
  if(!/^image\//i.test(image.headers.get('content-type')||'')){await image.body?.cancel();throw Error('Unexpected non-image response')}
  const bytes=Buffer.from(await image.arrayBuffer());if(!bytes.length)throw Error('Empty image');
  await writeFile(pathFor(a)+'.tmp',bytes);await rename(pathFor(a)+'.tmp',pathFor(a));
  return {status:'downloaded',mbid:g.id};
 }
 return {status:'no cover'};
}
async function save(){await writeFile(statePath+'.tmp',JSON.stringify(state,null,2));await rename(statePath+'.tmp',statePath)}
let attempted=0, downloaded=0, skipped=0, missing=0, errors=0, consecutiveErrors=0, cooldowns=0, retried=0;
const selected=albums.filter(a=>!artistFilter||a.artist.toLowerCase().includes(artistFilter));
console.log('Music Library cover downloader — '+selected.length+' releases selected. Ctrl+C to stop; existing artwork is retained.');
for(const a of albums){if(await exists(pathFor(a)))done.set(key(a),pathFor(a))}
let pending=[];
async function attempt(a,number){
 const name=a.artist+' — '+a.title;
 try{
  const result=await lookup(a);state[a.id]={...result,artist:a.artist,title:a.title};consecutiveErrors=0;cooldowns=0;
  if(result.status==='downloaded'){downloaded++;done.set(key(a),pathFor(a))}else missing++;
  console.log('['+number+'] '+result.status+': '+name);
 }catch(e){
  consecutiveErrors++;state[a.id]={status:'error',artist:a.artist,title:a.title,error:String(e.message)};
  console.log('['+number+'] ERROR: '+name+' — '+e.message);
  if(e.retryable)pending.push({a,number});else errors++;
 }
 await save();
 if(consecutiveErrors>=3){
  cooldowns++;consecutiveErrors=0;
  const pause=Math.max(Math.min(60000*2**Math.min(cooldowns-1,3),300000),nextAllowed-Date.now());
  nextAllowed=Math.max(nextAllowed,Date.now()+pause);
  console.log('Three consecutive album failures; pausing for '+Math.ceil(pause/1000)+'s before the next request, then continuing automatically.');
 }
}
for(const a of selected){
 if(attempted>=limit)break;
 if(await exists(pathFor(a))){skipped++;continue}
 if(done.has(key(a))){await copyFile(done.get(key(a)),pathFor(a));downloaded++;continue}
 if(!retryMissing&&['no match','no cover'].includes(state[a.id]?.status)){skipped++;continue}
 await attempt(a,++attempted);
}
// Revisit temporary failures automatically. Each pass waits before retrying,
// even if only one album is pending; Ctrl+C is the escape during a long outage.
let round=0;
while(pending.length){
 round++;
 const batch=pending;pending=[];
 const pause=Math.max(Math.min(60000*2**Math.min(round-1,3),300000),nextAllowed-Date.now());
 console.log('Retrying '+batch.length+' temporarily failed album(s) in '+Math.ceil(pause/1000)+'s (retry round '+round+').');
 nextAllowed=Math.max(nextAllowed,Date.now()+pause);
 for(const {a,number} of batch){
  if(await exists(pathFor(a))){skipped++;continue}
  if(done.has(key(a))){await copyFile(done.get(key(a)),pathFor(a));downloaded++;continue}
  retried++;await attempt(a,number+' retry '+round);
 }
}
console.log(`Finished. Downloaded: ${downloaded}; no match/cover: ${missing}; skipped: ${skipped}; unresolved errors: ${errors}; album retries: ${retried}.`);
if(errors)console.log('Some albums could not be downloaded. Run again to retry errors; existing artwork will be skipped.');
console.log('Reload index.html to see downloaded artwork.');
