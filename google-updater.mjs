import http from 'node:http';
import {readFile,writeFile,mkdir,rename,unlink} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {spawn} from 'node:child_process';
import './import-library.js';

export const DEFAULT_SHEET='https://docs.google.com/spreadsheets/d/1z_R_TKe_zoFspoPSHwIpwLOlwg0a4X_99RayWec-2a4';
const SCOPE='https://www.googleapis.com/auth/spreadsheets.readonly';
const GOOGLE_AUTH='https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN='https://oauth2.googleapis.com/token';
const ROOT=fileURLToPath(new URL('.',import.meta.url));
const CONFIG=process.platform==='win32'?join(process.env.LOCALAPPDATA||join(homedir(),'AppData','Local'),'MusicLibrary'):join(process.env.XDG_CONFIG_HOME||join(homedir(),'.config'),'music-library');
const importer=globalThis.LibraryImporter;
const nonce=()=>randomBytes(32).toString('base64url');
const digest=value=>createHash('sha256').update(value).digest('hex');
function error(message,status=400){return Object.assign(new Error(message),{status})}
function safeEqual(a,b){const aa=Buffer.from(String(a||'')),bb=Buffer.from(String(b||''));return aa.length===bb.length&&timingSafeEqual(aa,bb)}
export function spreadsheetId(value){
 const text=String(value??'').trim();
 if(/^[\w-]{20,150}$/.test(text))return text;
 let url;try{url=new URL(text)}catch{throw error('Enter a Google Sheets URL.')}
 const match=/^\/spreadsheets\/d\/([\w-]{20,150})(?:\/|$)/.exec(url.pathname);
 if(url.protocol!=='https:'||url.hostname!=='docs.google.com'||url.username||url.password||url.port||!match)throw error('Enter a valid Google Sheets URL.');
 return match[1];
}
function desktopClient(value){
 const c=value?.installed;
 if(!c||typeof c.client_id!=='string'||!c.client_id.endsWith('.apps.googleusercontent.com')||typeof c.client_secret!=='string'||!c.client_secret)throw error('Select an OAuth client JSON file created with application type Desktop app.');
 return {client_id:c.client_id,client_secret:c.client_secret};
}
async function optionalJSON(path){try{return JSON.parse(await readFile(path,'utf8'))}catch(e){if(e.code==='ENOENT')return null;throw error('Unable to read the saved Google credentials. Check the MusicLibrary settings folder.',500)}}
async function atomicWrite(path,contents,mode=0o600){
 const tmp=path+'.'+nonce()+'.tmp';
 try{await writeFile(tmp,contents,{flag:'wx',mode});await rename(tmp,path)}finally{await unlink(tmp).catch(()=>{})}
}
async function readBody(req){
 let size=0;const chunks=[];
 for await(const chunk of req){size+=chunk.length;if(size>1024*1024)throw error('Request too large.',413);chunks.push(chunk)}
 try{return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}')}catch{throw error('Invalid request.')}
}
function launchBrowser(url){
 const [cmd,args]=process.platform==='win32'?['rundll32.exe',['url.dll,FileProtocolHandler',url]]:process.platform==='darwin'?['open',[url]]:['xdg-open',[url]];
 const child=spawn(cmd,args,{detached:true,stdio:'ignore'});child.on('error',()=>{});child.unref();
}

export async function startUpdater({root=ROOT,configDir=CONFIG,fetchImpl=globalThis.fetch,openBrowser=true,idleMs=20*60*1000}={}){
 await mkdir(configDir,{recursive:true,mode:0o700});
 const credentialPath=join(configDir,'google-oauth-client.json'),tokenPath=join(configDir,'google-refresh-token.json');
 const albumPath=join(root,'albums.js'),page=await readFile(join(root,'google-updater.html'),'utf8');
 let credential=await optionalJSON(credentialPath),stored=await optionalJSON(tokenPath);
 if(credential&&(!credential.client_id||!credential.client_secret))throw error('Invalid saved Google credentials.',500);
 let refreshToken=stored?.client_id===credential?.client_id?stored?.refresh_token:null;
 let accessToken=null,expires=0,auth=null,authNotice='',preview=null,busy=false,origin='',idle,closed=false;
 const session=nonce();
 const sessionUrl=()=>origin+'/#session='+session;
 const status=()=>({configured:!!credential,connected:!!(refreshToken||accessToken),defaultSheet:DEFAULT_SHEET,notice:authNotice});
 const json=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))};
 const redirect=res=>{res.writeHead(303,{Location:sessionUrl()});res.end()};
 async function clearToken(){
  refreshToken=null;accessToken=null;expires=0;await unlink(tokenPath).catch(e=>{if(e.code!=='ENOENT')throw e});
 }
 async function tokenRequest(params){
  const response=await fetchImpl(GOOGLE_TOKEN,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params),signal:AbortSignal.timeout(45000)});
  const result=await response.json().catch(()=>({}));
  if(!response.ok){
   if(result.error==='invalid_grant'){await clearToken();throw error('Google authorisation has expired. Connect to Google again.',401)}
   throw error('Google authorisation failed ('+(result.error||response.status)+'). Check the OAuth client setup.',400);
  }
  if(typeof result.access_token!=='string')throw error('Google did not return an access token.',502);
  if(result.scope&&!result.scope.split(/\s+/).includes(SCOPE))throw error('Please allow read-only Google Sheets access.',403);
  accessToken=result.access_token;expires=Date.now()+Math.max(1,Number(result.expires_in)||3600)*1000;
  if(typeof result.refresh_token==='string'){
   refreshToken=result.refresh_token;
   await atomicWrite(tokenPath,JSON.stringify({client_id:credential.client_id,refresh_token:refreshToken}));
  }
  return accessToken;
 }
 async function token(){
  if(accessToken&&expires-Date.now()>60000)return accessToken;
  if(!credential||!refreshToken)throw error('Connect to Google first.',401);
  return tokenRequest({client_id:credential.client_id,client_secret:credential.client_secret,grant_type:'refresh_token',refresh_token:refreshToken});
 }
 async function googleJSON(url){
  const send=async()=>fetchImpl(url,{headers:{Authorization:'Bearer '+await token(),Accept:'application/json'},signal:AbortSignal.timeout(45000)});
  let result=await send();
  if(result.status===401){accessToken=null;expires=0;if(!refreshToken)throw error('Connect to Google again.',401);await result.body?.cancel();result=await send()}
  if(result.status===429||result.status>=500){await result.body?.cancel();await new Promise(r=>setTimeout(r,1200));result=await send()}
  const body=await result.json().catch(()=>({}));
  if(!result.ok){const msg=String(body.error?.message||'HTTP '+result.status).slice(0,500);throw error('Google Sheets: '+msg,result.status===401?401:400)}
  return body;
 }
 async function fetchSheet(id){
  const base='https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(id);
  const metadata=new URL(base);metadata.searchParams.set('fields','properties(title),sheets(properties(title))');
  const doc=await googleJSON(metadata);
  const titles=(doc.sheets||[]).map(s=>s.properties?.title).filter(Boolean);
  const main=titles.find(t=>t.trim().toLowerCase()==='music library'),links=titles.find(t=>t.trim().toLowerCase()==='drive links');
  if(!main)throw error('The Google Sheet has no Music Library tab. Check the sheet name.');
  const values=new URL(base+'/values:batchGet');
  for(const name of [main,links].filter(Boolean))values.searchParams.append('ranges',"'"+name.replace(/'/g,"''")+"'");
  values.searchParams.set('valueRenderOption','UNFORMATTED_VALUE');values.searchParams.set('majorDimension','ROWS');
  const result=await googleJSON(values);
  if(!Array.isArray(result.valueRanges)||result.valueRanges.length!==(links?2:1))throw error('Google Sheets returned an incomplete response.',502);
  const rows=importer.readSheetRows(result.valueRanges[0].values||[],links?(result.valueRanges[1].values||[]):null);
  return {rows,title:doc.properties?.title||'Google Sheet'};
 }
 function shutdown(){
  if(closed)return;closed=true;clearTimeout(idle);server.close();server.closeAllConnections?.();
 }
 function resetIdle(){clearTimeout(idle);idle=setTimeout(shutdown,idleMs)}
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  if(req.headers.host!==new URL(origin).host){json(res,403,{error:'Invalid host.'});return}
  resetIdle();
  let url;try{url=new URL(req.url,origin)}catch{json(res,400,{error:'Invalid request.'});return}
  if(req.method==='GET'&&url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});res.end(page);return}
  if(req.method==='GET'&&url.pathname==='/favicon.ico'){res.writeHead(204);res.end();return}
  if(req.method==='GET'&&url.pathname==='/oauth/callback'){
   const pending=auth;auth=null;
   if(!pending||Date.now()-pending.created>10*60*1000||!safeEqual(url.searchParams.get('state'),pending.state)){json(res,400,{error:'Invalid or expired OAuth request. Return to the updater and connect again.'});return}
   if(busy){json(res,409,{error:'An update is already running. Return to the updater.'});return}
   busy=true;
   try{
    if(url.searchParams.has('error'))throw error('Google connection was cancelled or denied.');
    const code=url.searchParams.get('code');if(!code)throw error('Google did not return an authorisation code.');
    await tokenRequest({client_id:credential.client_id,client_secret:credential.client_secret,code,code_verifier:pending.verifier,grant_type:'authorization_code',redirect_uri:origin+'/oauth/callback'});
    authNotice='Google connected. You can now preview the spreadsheet.';
   }catch(e){authNotice=e.message||'Google authorisation failed.'}finally{busy=false}
   redirect(res);return;
  }
  if(req.method!=='POST'||!url.pathname.startsWith('/api/')){json(res,404,{error:'Not found.'});return}
  if(req.headers.origin!==origin||!safeEqual(req.headers['x-music-session'],session)){json(res,403,{error:'This update session is not authorised. Reopen the local updater.'});return}
  if(url.pathname==='/api/status'){json(res,200,status());return}
  if(busy){json(res,409,{error:'Another update is in progress.'});return}
  busy=true;
  try{
   const body=await readBody(req);
   switch(url.pathname){
    case '/api/credentials':{
     const next=desktopClient(body.client);
     if(credential?.client_id!==next.client_id||credential?.client_secret!==next.client_secret)await clearToken();
     credential=next;await atomicWrite(credentialPath,JSON.stringify(credential));authNotice='OAuth client saved locally.';preview=null;
     json(res,200,status());break;
    }
    case '/api/connect':{
     if(!credential)throw error('Select your Desktop OAuth client JSON file first.');
     const verifier=nonce()+nonce(),state=nonce();auth={verifier,state,created:Date.now()};
     const link=new URL(GOOGLE_AUTH);
     for(const [k,v] of Object.entries({client_id:credential.client_id,redirect_uri:origin+'/oauth/callback',response_type:'code',scope:SCOPE,access_type:'offline',prompt:'consent',state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}))link.searchParams.set(k,v);
     json(res,200,{url:link.href});break;
    }
    case '/api/disconnect':await clearToken();preview=null;auth=null;authNotice='Google disconnected.';json(res,200,status());break;
    case '/api/preview':{
     preview=null;const id=spreadsheetId(body.sheet),before=await readFile(albumPath,'utf8');
     const old=importer.parseData(before),{rows,title}=await fetchSheet(id),result=importer.reconcile(old,rows);
     preview={id:nonce(),beforeHash:digest(before),state:result.state};
     json(res,200,{previewId:preview.id,title,summary:result.summary});break;
    }
    case '/api/save':{
     if(!preview||!safeEqual(body.previewId,preview.id))throw error('Preview the Google Sheet before saving.');
     const before=await readFile(albumPath,'utf8');if(digest(before)!==preview.beforeHash){preview=null;throw error('The local library changed after the preview. Preview again before saving.',409)}
     // Save a recoverable local backup first; leave all cover images and download state untouched.
     await atomicWrite(albumPath+'.backup',before);
     await atomicWrite(albumPath,importer.serialise(preview.state));preview=null;
     json(res,200,{saved:true,message:'Library updated. Refresh index.html to see your changes.'});
     setTimeout(shutdown,1000);break;
    }
    case '/api/close':json(res,200,{closed:true});setTimeout(shutdown,250);break;
    default:json(res,404,{error:'Not found.'});
   }
  }catch(e){json(res,e.status||500,{error:e.message||'Update failed. Your library was not modified.'})}finally{busy=false}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
 origin='http://127.0.0.1:'+server.address().port;resetIdle();
 if(openBrowser){console.log('Music Library Google updater. Open this local URL if your browser does not launch:');console.log(sessionUrl());launchBrowser(sessionUrl())}
 return {origin,session,shutdown};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 startUpdater().catch(e=>{console.error('Unable to start updater: '+e.message);process.exitCode=1});
}
