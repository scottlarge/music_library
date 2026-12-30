/* Local XLSX reader for the Music Library workbook. No network dependencies. */
(function(root){
'use strict';
const FORMAT_COLUMNS=[['cd','CD'],['digital','Digital'],['vinyl album','Vinyl Album'],['vinyl 7','Vinyl 7"'],['vinyl 10','Vinyl 10"'],['vinyl 12','Vinyl 12"'],['vinyl flexi','Vinyl Flexi'],['tape','Tape']];
const MAX_BYTES=32*1024*1024;
const decoder=new TextDecoder('utf-8');
const required=['artist','album','tracks',...FORMAT_COLUMNS.map(([key])=>key)];
function fail(message){throw new Error(message)}
function workbookZip(buffer){
 const bytes=new Uint8Array(buffer), view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(bytes.length<22||bytes.length>MAX_BYTES)fail('Choose an unencrypted .xlsx workbook smaller than 32 MB.');
 const u16=offset=>view.getUint16(offset,true),u32=offset=>view.getUint32(offset,true);
 let end=-1;
 for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--)if(u32(p)===0x06054b50&&p+22+u16(p+20)===bytes.length){end=p;break}
 if(end<0||u16(end+4)||u16(end+6))fail('Not a supported Excel .xlsx file.');
 const count=u16(end+10),offset=u32(end+16),size=u32(end+12);
 if(count===65535||offset+size>end)fail('Unsupported ZIP directory.');
 const entries=new Map();let p=offset;
 for(let i=0;i<count;i++){
  if(p+46>offset+size||u32(p)!==0x02014b50)fail('Invalid workbook ZIP directory.');
  const flags=u16(p+8),method=u16(p+10),compressed=u32(p+20),uncompressed=u32(p+24),nameLen=u16(p+28),extra=u16(p+30),comment=u16(p+32),local=u32(p+42);
  const next=p+46+nameLen+extra+comment;if(next>offset+size)fail('Invalid workbook ZIP entry.');
  const name=decoder.decode(bytes.subarray(p+46,p+46+nameLen));
  entries.set(name,{flags,method,compressed,uncompressed,local});p=next;
 }
 return {has:name=>entries.has(name),async text(name){
  const e=entries.get(name);if(!e)fail('Missing workbook part: '+name);
  if((e.flags&1)||e.uncompressed>MAX_BYTES||e.compressed>MAX_BYTES||e.local+30>offset||u32(e.local)!==0x04034b50)fail('Unsupported or oversized workbook entry.');
  const start=e.local+30+u16(e.local+26)+u16(e.local+28);
  if(start+e.compressed>offset)fail('Invalid workbook entry size.');
  let result=bytes.subarray(start,start+e.compressed);
  if(e.method===8){
   if(typeof DecompressionStream==='undefined')fail('This browser cannot unpack Excel files. Please use an up-to-date Chrome or Edge.');
   const reader=new Blob([result]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
   const chunks=[];let length=0;
   try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>e.uncompressed||length>MAX_BYTES)fail('Workbook entry exceeds declared size.');chunks.push(value)}}finally{await reader.cancel().catch(()=>{})}
   result=new Uint8Array(length);let pos=0;for(const chunk of chunks){result.set(chunk,pos);pos+=chunk.length}
  }else if(e.method!==0)fail('Unsupported workbook compression.');
  if(result.length!==e.uncompressed)fail('Workbook entry has an invalid size.');
  return decoder.decode(result);
 }};
}
const descendants=(node,name)=>Array.from(node.getElementsByTagNameNS('*',name));
const child=(node,name)=>Array.from(node.children||[]).find(el=>el.localName===name);
function xml(text){
 if(/<!DOCTYPE/i.test(text))fail('Unsupported XML declaration in workbook.');
 const doc=new DOMParser().parseFromString(text,'application/xml');
 if(descendants(doc,'parsererror').length)fail('Invalid XML in workbook.');
 return doc;
}
function resolvePart(target){
 const path=target.startsWith('/')?target.slice(1):'xl/'+target,parts=[];
 for(const segment of path.split('/')){if(segment==='..')parts.pop();else if(segment&&segment!=='.')parts.push(segment)}
 return parts.join('/');
}
function richText(node){
 if(!node)return '';
 return Array.from(node.children||[]).map(el=>el.localName==='t'?el.textContent:el.localName==='r'?(child(el,'t')?.textContent||''):'').join('');
}
function headerKey(value){return String(value??'').trim().toLowerCase().replace(/[“”"]/g,'').replace(/\s+/g,' ')}
function cellColumn(ref){
 const m=/^([A-Z]+)\d+$/i.exec(ref||'');if(!m)return -1;
 let col=0;for(const c of m[1].toUpperCase())col=col*26+c.charCodeAt(0)-64;
 return col-1;
}
function cellValue(c,strings){
 const type=c.getAttribute('t')||'',v=child(c,'v')?.textContent??'';
 if(type==='s'){const n=Number(v);if(!Number.isInteger(n)||n<0||n>=strings.length)fail('Invalid shared string in workbook.');return strings[n]}
 if(type==='inlineStr')return richText(child(c,'is'));
 if(type==='e')return '';
 return v;
}
const driveHeaders=['google drive','google drive url','google drive link','google drive folder','google drive folder url','drive url','drive link'];
function safeDriveUrl(value){
 try{
  const u=new URL(String(value??'').trim());
  if(u.protocol!=='https:'||u.hostname!=='drive.google.com'||u.username||u.password||u.port)return '';
  const folder=/^\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]+\/?$/.test(u.pathname);
  const file=/^\/file\/d\/[A-Za-z0-9_-]+(?:\/view)?\/?$/.test(u.pathname);
  const open=u.pathname==='/open'&&/^[A-Za-z0-9_-]+$/.test(u.searchParams.get('id')||'');
  return folder||file||open?u.href:'';
 }catch{return ''}
}
const nameKey=s=>String(s).normalize('NFC').replace(/\s+/g,' ').trim().toLowerCase();
const driveKey=(artist,title)=>JSON.stringify([nameKey(artist),nameKey(title)]);
function relationshipId(node){return node.getAttribute('r:id')||Array.from(node.attributes||[]).find(a=>a.localName==='id')?.value}
function readCells(row,strings){
 const values=[],refs=[];let nextCol=0;
 for(const c of Array.from(row.children||[]).filter(el=>el.localName==='c')){
  const ref=c.getAttribute('r')||'';let col=cellColumn(ref);if(col<0)col=nextCol;nextCol=col+1;
  if(col>16383)fail('Invalid Excel column.');values[col]=cellValue(c,strings);refs[col]=ref.toUpperCase();
 }
 return {values,refs};
}
function columnMap(values){const names=new Map();values.forEach((v,i)=>names.set(headerKey(v),i));return names}
function linkColumn(cols,extra=false){return [...driveHeaders,...(extra?['url','link']:[])].find(h=>cols.has(h))}
async function sheetContents(zip,path){
 const doc=xml(await zip.text(path)),hyperlinks=new Map(),idx=path.lastIndexOf('/');
 const relPath=path.substring(0,idx+1)+'_rels/'+path.substring(idx+1)+'.rels';
 if(zip.has(relPath)){
  const rels=xml(await zip.text(relPath));
  const targets=new Map(descendants(rels,'Relationship').filter(r=>r.getAttribute('TargetMode')==='External'&&(r.getAttribute('Type')||'').endsWith('/hyperlink')).map(r=>[r.getAttribute('Id'),safeDriveUrl(r.getAttribute('Target'))]));
  for(const h of descendants(doc,'hyperlink')){
   const ref=(h.getAttribute('ref')||'').toUpperCase(),target=targets.get(relationshipId(h));
   if(ref&&target)hyperlinks.set(ref,target);
  }
 }
 return {rows:descendants(doc,'row'),hyperlinks};
}
async function readWorkbook(buffer){
 const zip=workbookZip(buffer),wb=xml(await zip.text('xl/workbook.xml')),rels=xml(await zip.text('xl/_rels/workbook.xml.rels'));
 const relationships=new Map(descendants(rels,'Relationship').filter(r=>r.getAttribute('TargetMode')!=='External').map(r=>[r.getAttribute('Id'),r]));
 const stringsRel=[...relationships.values()].find(r=>(r.getAttribute('Type')||'').endsWith('/sharedStrings'));
 const stringsPath=stringsRel?resolvePart(stringsRel.getAttribute('Target')):'xl/sharedStrings.xml';
 const strings=zip.has(stringsPath)?descendants(xml(await zip.text(stringsPath)),'si').map(richText):[];
 const sheets=descendants(wb,'sheet');
 const sheetName=sheet=>(sheet.getAttribute('name')||'').trim().toLowerCase();
 const pathOf=sheet=>{const relation=relationships.get(relationshipId(sheet));return relation&&(relation.getAttribute('Type')||'').endsWith('/worksheet')?resolvePart(relation.getAttribute('Target')):''};
 const named=sheets.find(sheet=>sheetName(sheet)==='music library');
 const linksSheet=sheets.find(sheet=>sheetName(sheet)==='drive links');
 const links=new Map();
 if(linksSheet&&pathOf(linksSheet)){
  const {rows,hyperlinks}=await sheetContents(zip,pathOf(linksSheet));let cols=null,urlHeader;
  for(const row of rows){
   const {values,refs}=readCells(row,strings);
   if(!cols){const names=columnMap(values);const header=linkColumn(names,true);if(names.has('artist')&&names.has('album')&&header){cols=names;urlHeader=header}continue}
   const artist=String(values[cols.get('artist')]??''),title=String(values[cols.get('album')]??'');
   const index=cols.get(urlHeader),url=hyperlinks.get(refs[index])||safeDriveUrl(values[index]);
   if(!artist.trim()||!title.trim()||!url)continue;
   const k=driveKey(artist,title);if(!links.has(k))links.set(k,new Set());links.get(k).add(url);
  }
  if(!cols)fail('The Drive Links sheet needs Artist, Album and Google Drive columns.');
 }
 // Prefer the named Music Library sheet; otherwise look for the original collection headers.
 for(const sheet of named?[named]:sheets){
  const path=pathOf(sheet);if(!path||sheet===linksSheet)continue;
  const {rows,hyperlinks}=await sheetContents(zip,path);let cols=null,urlHeader;
  const albums=[];let ambiguous=0;
  for(const row of rows){
   const {values,refs}=readCells(row,strings);
   if(!cols){
    const names=columnMap(values);
    if(required.every(key=>names.has(key))){cols=names;urlHeader=linkColumn(names)}
    continue;
   }
   const get=key=>String(values[cols.get(key)]??'');
   const artist=get('artist'),title=get('album');
   if(!artist.trim()&&!title.trim())continue; // including the spreadsheet footer totals
   if(!artist.trim()||!title.trim())fail('Missing artist or album title on row '+(row.getAttribute('r')||'?')+'.');
   const rawTracks=get('tracks').trim();const tracks=rawTracks===''?null:Number(rawTracks);
   if(tracks!==null&&(!Number.isSafeInteger(tracks)||tracks<0))fail('Invalid track count on row '+(row.getAttribute('r')||'?')+'.');
   const formats=[];
   for(const [key,label] of FORMAT_COLUMNS){
    const value=get(key).trim().toUpperCase();
    if(value==='P')formats.push(label);
    else if(value&&!['0','FALSE'].includes(value))fail('Unexpected format marker in '+label+' on row '+(row.getAttribute('r')||'?')+'. Use P for an owned format or leave it blank.');
   }
   const album={artist,title,tracks,formats};
   if(urlHeader||linksSheet){
    const index=cols.get(urlHeader);
    const direct=urlHeader?(hyperlinks.get(refs[index])||safeDriveUrl(values[index])):'';
    const candidates=links.get(driveKey(artist,title));
    if(formats.includes('Digital')&&!direct&&candidates?.size>1)ambiguous++;
    album.driveUrl=formats.includes('Digital')?(direct||(candidates?.size===1?[...candidates][0]:'')):'';
   }
   albums.push(album);
  }
  if(cols){
   if(!albums.length)fail('No album rows found. Your existing collection has not been changed.');
   Object.defineProperty(albums,'driveDiagnostics',{value:{ambiguous},enumerable:false});
   return albums;
  }
 }
 fail('Could not find the Music Library columns (artist, album, tracks, CD, digital, vinyl formats and tape).');
}
// Google Sheets values API returns evaluated values, one array per row.
function readSheetRows(musicRows,linkRows=null){
 if(!Array.isArray(musicRows)||(linkRows!==null&&!Array.isArray(linkRows)))fail('Invalid spreadsheet response.');
 const links=new Map();
 if(linkRows!==null){
  let columns=null,urlHeader;
  for(const values of linkRows){
   if(!Array.isArray(values))continue;
   if(!columns){const names=columnMap(values),header=linkColumn(names,true);if(names.has('artist')&&names.has('album')&&header){columns=names;urlHeader=header}continue}
   const artist=String(values[columns.get('artist')]??''),title=String(values[columns.get('album')]??''),url=safeDriveUrl(values[columns.get(urlHeader)]);
   if(!artist.trim()||!title.trim()||!url)continue;
   const k=driveKey(artist,title);if(!links.has(k))links.set(k,new Set());links.get(k).add(url);
  }
  if(!columns)fail('The Drive Links tab needs Artist, Album and Google Drive columns.');
 }
 let cols=null,urlHeader,ambiguous=0;
 const albums=[];
 for(let row=0;row<musicRows.length;row++){
  const values=musicRows[row];if(!Array.isArray(values))continue;
  if(!cols){const names=columnMap(values);if(required.every(key=>names.has(key))){cols=names;urlHeader=linkColumn(names)}continue}
  const get=key=>String(values[cols.get(key)]??'');
  const artist=get('artist'),title=get('album');
  if(!artist.trim()&&!title.trim())continue;
  if(!artist.trim()||!title.trim())fail('Missing artist or album title on row '+(row+1)+'.');
  const rawTracks=get('tracks').trim(),tracks=rawTracks===''?null:Number(rawTracks);
  if(tracks!==null&&(!Number.isSafeInteger(tracks)||tracks<0))fail('Invalid track count on row '+(row+1)+'.');
  const formats=[];
  for(const [key,label] of FORMAT_COLUMNS){
   const value=get(key).trim().toUpperCase();
   if(value==='P')formats.push(label);
   else if(value&&!['0','FALSE'].includes(value))fail('Unexpected format marker in '+label+' on row '+(row+1)+'. Use P for an owned format or leave it blank.');
  }
  const album={artist,title,tracks,formats};
  if(urlHeader||linkRows!==null){
   const direct=urlHeader?safeDriveUrl(get(urlHeader)):'',candidates=links.get(driveKey(artist,title));
   if(formats.includes('Digital')&&!direct&&candidates?.size>1)ambiguous++;
   album.driveUrl=formats.includes('Digital')?(direct||(candidates?.size===1?[...candidates][0]:'')):'';
  }
  albums.push(album);
 }
 if(!cols)fail('Could not find the Music Library columns (artist, album, tracks, CD, digital, vinyl formats and tape).');
 if(!albums.length)fail('No album rows found. Your existing collection has not been changed.');
 Object.defineProperty(albums,'driveDiagnostics',{value:{ambiguous},enumerable:false});
 return albums;
}
function normalState(value){
 if(Array.isArray(value))return {version:2,albums:value,retired:[],nextId:1};
 if(value&&value.version===2&&Array.isArray(value.albums)&&Array.isArray(value.retired)&&Number.isSafeInteger(value.nextId)&&value.nextId>0)return value;
 fail('This library data file is not supported.');
}
const key=a=>JSON.stringify([a.artist.normalize('NFC').trim().toLowerCase(),a.title.normalize('NFC').trim().toLowerCase()]);
const same=(a,b)=>a.artist===b.artist&&a.title===b.title&&a.tracks===b.tracks&&JSON.stringify(a.formats)===JSON.stringify(b.formats)&&(!Object.hasOwn(b,'driveUrl')||(a.driveUrl||'')===(b.driveUrl||''));
function reconcile(previous,imported){
 const old=normalState(previous),active=new Map(),retired=new Map(),used=new Set(),allIds=new Set(),output=[];
 const put=(map,a)=>{const k=key(a);if(!map.has(k))map.set(k,[]);map.get(k).push(a);allIds.add(a.id)};
 old.albums.forEach(a=>put(active,a));old.retired.forEach(a=>put(retired,a));
 let nextId=old.nextId,added=0,updated=0,restored=0,unchanged=0;
 for(const row of imported){
  const k=key(row),available=(active.get(k)||[]).filter(a=>!used.has(a.id));
  const saved=available.find(a=>same(a,row))||available[0];
  const prior=(retired.get(k)||[]).find(a=>!used.has(a.id));
  let id;
  if(saved){id=saved.id;if(same(saved,row)&&!(saved.driveUrl&&!row.formats.includes('Digital')))unchanged++;else updated++}
  else if(prior){id=prior.id;restored++}
  else{do{id='n'+String(nextId++).padStart(6,'0')}while(allIds.has(id));allIds.add(id);added++}
  const {driveUrl,...details}=row;
  const next={id,...details};
  const retained=Object.hasOwn(row,'driveUrl')?driveUrl:(saved||prior)?.driveUrl;
  const valid=next.formats.includes('Digital')?safeDriveUrl(retained):'';
  if(valid)next.driveUrl=valid;
  used.add(id);output.push(next);
 }
 const removed=old.albums.filter(a=>!used.has(a.id));
 return {state:{version:2,albums:output,retired:[...old.retired.filter(a=>!used.has(a.id)),...removed],nextId},summary:{added,updated,removed:removed.length,restored,unchanged,total:output.length,linked:output.filter(a=>a.driveUrl).length,unlinked:output.filter(a=>a.formats.includes('Digital')&&!a.driveUrl).length,ambiguous:imported.driveDiagnostics?.ambiguous||0}};
}
function serialise(state){return 'window.MUSIC_LIBRARY = '+JSON.stringify(state).replace(/<\//g,'<\\/')+';\n'}
function parseData(text){
 const match=/^\s*window\.MUSIC_LIBRARY\s*=\s*([\s\S]*?)\s*;\s*$/.exec(text);
 if(!match)fail('The selected folder does not contain a recognised library data file.');
 return normalState(JSON.parse(match[1]));
}
root.LibraryImporter={readWorkbook,readSheetRows,normalState,reconcile,serialise,parseData,safeDriveUrl};
})(typeof window==='undefined'?globalThis:window);
