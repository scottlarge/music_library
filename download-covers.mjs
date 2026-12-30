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
const done=new Map();let lastRequest=0;
const agent='PersonalMusicLibrary/1.0 (local personal cover downloader)';
async function request(url,accept){
 // A conservative request cadence; never send more than one request per second to MusicBrainz.
 const delay=1200-(Date.now()-lastRequest);if(delay>0)await sleep(delay);
 for(let n=0;n<3;n++){
  lastRequest=Date.now();
  const res=await fetch(url,{headers:{'User-Agent':agent,Accept:accept},signal:AbortSignal.timeout(30000)});
  if([429,500,502,503,504].includes(res.status)){
   await res.body?.cancel();
   const retry=Number(res.headers.get('retry-after'));await sleep(Math.max(5000*(n+1),Number.isFinite(retry)?retry*1000:0));continue;
  }
  return res;
 }
 throw new Error('Service temporarily unavailable. Please retry later.');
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
let attempted=0, downloaded=0, skipped=0, missing=0, errors=0, consecutiveErrors=0;
const selected=albums.filter(a=>!artistFilter||a.artist.toLowerCase().includes(artistFilter));
console.log('Music Library cover downloader — '+selected.length+' releases selected. Ctrl+C to stop; existing artwork is retained.');
for(const a of albums){if(await exists(pathFor(a)))done.set(key(a),pathFor(a))}
for(const a of selected){
 if(attempted>=limit)break;
 if(await exists(pathFor(a))){skipped++;continue}
 if(done.has(key(a))){await copyFile(done.get(key(a)),pathFor(a));downloaded++;continue}
 if(!retryMissing&&['no match','no cover'].includes(state[a.id]?.status)){skipped++;continue}
 attempted++;
 const name=a.artist+' — '+a.title;
 try{
  const result=await lookup(a);state[a.id]={...result,artist:a.artist,title:a.title};consecutiveErrors=0;
  if(result.status==='downloaded'){downloaded++;done.set(key(a),pathFor(a))}else missing++;
  console.log('['+attempted+'] '+result.status+': '+name);
 }catch(e){
  errors++;consecutiveErrors++;state[a.id]={status:'error',artist:a.artist,title:a.title,error:String(e.message)};
  console.log('['+attempted+'] ERROR: '+name+' — '+e.message);
 }
 await save();
 if(consecutiveErrors>=3){console.log('Three consecutive request failures; stopping. Run again when the service/network is available.');break}
}
console.log(`Finished. Downloaded: ${downloaded}; no match/cover: ${missing}; skipped: ${skipped}; errors: ${errors}.`);
console.log('Reload index.html to see downloaded artwork.');
