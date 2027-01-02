// Shared, plain-text operational template engine. No booking data is stored in templates.
(function(root){
'use strict';
const STANDARD='standard',empty=()=>({version:1,defaultId:STANDARD,templates:[]});
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const capture=v=>Array.isArray(v)?v.map(capture).filter(Boolean).join(', '):v==null||!['string','number','boolean'].includes(typeof v)?'':String(v).trim();
const missing=v=>/^(?:tbc|tbd|unknown|pending(?: submission)?|not (?:yet )?(?:confirmed|provided|known|booked)|to be (?:confirmed|advised|determined)|awaiting confirmation|[-—])$/i.test(v);
const na=v=>/^(?:n\s*\/?\s*a|not applicable|none(?: declared)?|nil|no (?:special )?requests?)\.?$/i.test(v);
const key=v=>v.replace(/\s+/g,' ').trim().toLowerCase();
const safeString=(v,n)=>typeof v==='string'&&v.trim().length>0&&v.length<=n&&!/[\r\n\u2028\u2029]/.test(v);
function validate(raw){
 if(!raw||raw.version!==1||!Array.isArray(raw.templates)||raw.templates.length>12)throw Error('Invalid template settings (maximum 12 templates).');
 const ids=new Set(),names=new Set();
 for(const t of raw.templates){
  if(!/^ct-[a-z0-9-]{1,60}$/.test(t.id)||ids.has(t.id)||!safeString(t.name,80)||names.has(key(t.name))||!Array.isArray(t.fields)||!t.fields.length||t.fields.length>100)throw Error('Each template needs a unique name and 1–100 fields.');
  ids.add(t.id);names.add(key(t.name));const keys=new Set();
  for(const f of t.fields){
   if(!safeString(f.key,180)||keys.has(f.key)||!safeString(f.label,100)||!['booking','suite','guest'].includes(f.group)||typeof f.dedupe!=='boolean'||typeof f.omitNA!=='boolean')throw Error('Check the field headings and grouping. Each field can be included once.');
   keys.add(f.key);
  }
 }
 if(raw.defaultId!==STANDARD&&!ids.has(raw.defaultId))throw Error('Choose an existing default template.');
 return JSON.parse(JSON.stringify(raw));
}
function config(raw){try{return validate(raw)}catch{return empty()}}
function selected(raw,id){const c=config(raw);return c.templates.find(t=>t.id===(id||c.defaultId))||null}
function options(raw,id,standardName='Standard handover'){const c=config(raw),sel=selected(c,id)?.id||STANDARD;return [[STANDARD,standardName],...c.templates.map(t=>[t.id,t.name])].map(([v,l])=>'<option value="'+esc(v)+'"'+(v===sel?' selected':'')+'>'+esc(l)+'</option>').join('')}
function format(template,resolver,catalog,suites=[]){
 const fields=new Map(catalog.map(x=>[x.key,x])),sections=[];
 for(const f of template.fields){
  const def=fields.get(f.key);if(!def)continue;
  let rows=(resolver(f.key)||[]).map(r=>({...r,value:capture(r.value)})).filter(r=>r.value&&!missing(r.value));
  if(f.omitNA)rows=rows.filter(r=>!na(r.value));
  if(!rows.length)continue;
  // Never remove guest attribution; booking grouping applies only to shared fields.
  const group=def.scope==='guest'?'guest':def.scope==='booking'?'booking':f.group==='booking'?'booking':'suite';
  const items=[];
  if(group==='booking'&&def.scope==='suite'&&f.dedupe){
   const partitions=new Map();
   for(const r of rows){const k=key(r.value);if(!partitions.has(k))partitions.set(k,{value:r.value,suites:[]});const p=partitions.get(k);if(r.suite&&!p.suites.includes(r.suite))p.suites.push(r.suite)}
   for(const p of partitions.values())items.push({value:p.value,label:p.suites.length===suites.length&&suites.length>0?'':p.suites.join(' & ')});
  }else{
   const seen=new Set();
   for(const r of rows){
    const label=group==='guest'?[r.suite,r.guest].filter(Boolean).join(' / '):def.scope==='suite'?r.suite||'':'';
    const k=key(label+'\u0001'+r.value);if(f.dedupe&&seen.has(k))continue;seen.add(k);items.push({value:r.value,label});
   }
  }
  const lines=['— '+f.label+':'];
  for(const item of items){
   const parts=item.value.split(/\r\n?|\n|\u2028|\u2029/).map(x=>x.trim()).filter(Boolean);
   if(item.label&&parts.length>1){lines.push('    • '+item.label+':',...parts.map(x=>'        – '+x))}
   else lines.push(...parts.map(x=>'    • '+(item.label?item.label+': ':'')+x));
  }
  sections.push(lines.join('\n'));
 }
 return sections.join('\n\n');
}
function mount(host,{initial,catalog,standardName='Standard handover',starterKeys=[],save,close}){
 const draft=config(initial),defs=new Map(catalog.map(x=>[x.key,x]));let current=draft.templates[0]?.id||'',drag=-1,saving=false;
 const template=()=>draft.templates.find(t=>t.id===current);
 const newField=k=>{const d=defs.get(k);return {key:k,label:d.label.slice(0,100),group:d.scope==='suite'?'booking':d.scope,dedupe:true,omitNA:true}};
 const button=(label,action,more='')=>'<button type="button" class="ct-button" data-ct="'+action+'" '+more+'>'+label+'</button>';
 function show(){
  const t=template();
  host.innerHTML='<div class="ct-editor"><div class="ct-top"><div><h2>Copy &amp; paste templates</h2><p>Choose fields, customise headings and ordering, and preview the notes. Guest records are never changed.</p></div>'+button('Close','close')+'</div><div class="ct-toolbar"><label>Template<select data-ct-input="template"><option value="">Choose a custom template</option>'+draft.templates.map(x=>'<option value="'+esc(x.id)+'"'+(x.id===current?' selected':'')+'>'+esc(x.name)+'</option>')+'</select></label>'+button('New template','new')+(t?button('Duplicate','duplicate')+button('Delete','delete'):'')+'</div><label>Default for staff<select data-ct-input="default">'+[[STANDARD,standardName],...draft.templates.map(x=>[x.id,x.name])].map(([v,l])=>'<option value="'+esc(v)+'"'+(v===draft.defaultId?' selected':'')+'>'+esc(l)+'</option>').join('')+'</select></label>'+
  (t?'<label>Template name<input data-ct-input="name" maxlength="80" value="'+esc(t.name)+'"></label><div class="ct-fields">'+t.fields.map((f,i)=>{const d=defs.get(f.key);return '<div class="ct-row" draggable="true" data-ct-row="'+i+'"><div class="ct-row-top"><strong>'+esc(d?.label||f.key+' (archived field)')+'</strong><div>'+button('↑','up','aria-label="Move up" data-i="'+i+'" '+(!i?'disabled':''))+button('↓','down','aria-label="Move down" data-i="'+i+'" '+(i===t.fields.length-1?'disabled':''))+button('Remove','remove','data-i="'+i+'"')+'</div></div><label>Heading<input maxlength="100" data-ct-input="label" data-i="'+i+'" value="'+esc(f.label)+'"></label><div class="ct-row-options">'+(d?.scope==='suite'?'<label>Group by<select data-ct-input="group" data-i="'+i+'"><option value="booking"'+(f.group==='booking'?' selected':'')+'>Booking</option><option value="suite"'+(f.group==='suite'?' selected':'')+'>Accommodation</option></select></label>':'<span>'+esc(d?.scope==='guest'?'Per guest':'Per booking')+'</span>')+'<label class="ct-check"><input type="checkbox" data-ct-input="dedupe" data-i="'+i+'" '+(f.dedupe?'checked':'')+'> Combine identical</label><label class="ct-check"><input type="checkbox" data-ct-input="omitNA" data-i="'+i+'" '+(f.omitNA?'checked':'')+'> Omit N/A / none</label></div></div>'}).join('')+'</div><div class="ct-toolbar"><label>Add a field<select data-ct-input="add"><option value="">Select a captured field</option>'+catalog.filter(d=>!t.fields.some(f=>f.key===d.key)).map(d=>'<option value="'+esc(d.key)+'">'+esc(d.label)+' ('+esc(d.scope)+')</option>').join('')+'</select></label></div><h3>Preview (fictional example)</h3><pre class="ct-preview"></pre>':'<p>The built-in template stays available and cannot be edited or removed. Create a new template to choose your own fields.</p>')+'<p class="ct-status" role="status"></p><div class="ct-toolbar">'+button('Save templates','save')+button('Close without saving','close')+'</div></div>';
  preview();
 }
 function preview(){const p=host.querySelector('.ct-preview'),t=template();if(!p||!t)return;const sample=d=>d.scope==='booking'?[{value:'Example '+d.label.toLowerCase()}]:d.scope==='guest'?[{suite:'Suite A',guest:'Alex Morgan',value:'Example '+d.label.toLowerCase()},{suite:'Suite B',guest:'Jordan Ellis',value:'Example '+d.label.toLowerCase()}]:[{suite:'Suite A',value:'Example '+d.label.toLowerCase()},{suite:'Suite B',value:'Example '+d.label.toLowerCase()}];p.textContent=format(t,k=>defs.has(k)?sample(defs.get(k)):[],catalog,['Suite A','Suite B'])||'No fields selected.'}
 function status(msg){const n=host.querySelector('.ct-status');if(n)n.textContent=msg}
 function add(duplicate){if(draft.templates.length>=12)return status('A maximum of 12 custom templates can be saved.');const base=duplicate?template():null;let name=base?base.name.slice(0,65)+' copy':'New template',n=2;while(draft.templates.some(t=>key(t.name)===key(name)))name=(base?base.name.slice(0,65)+' copy':'New template')+' '+n++;const t={id:'ct-'+(globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2)),name,fields:base?JSON.parse(JSON.stringify(base.fields)):starterKeys.filter(k=>defs.has(k)).map(newField)};draft.templates.push(t);current=t.id;show()}
 function move(i,j){const t=template();if(!t||j<0||j>=t.fields.length||i<0||i>=t.fields.length)return;const [f]=t.fields.splice(i,1);t.fields.splice(j,0,f);show()}
 host.addEventListener('input',e=>{const a=e.target.dataset.ctInput,t=template(),i=Number(e.target.dataset.i);if(!t)return;if(a==='name'){t.name=e.target.value;const o=host.querySelector('[data-ct-input="template"] option:checked');if(o)o.textContent=t.name;const d=Array.from(host.querySelector('[data-ct-input="default"]').options).find(o=>o.value===t.id);if(d)d.textContent=t.name}else if(a==='label'){t.fields[i].label=e.target.value;preview()}});
 host.addEventListener('change',e=>{const a=e.target.dataset.ctInput,t=template(),i=Number(e.target.dataset.i);if(a==='template'){current=e.target.value;show()}else if(a==='default')draft.defaultId=e.target.value;else if(a==='add'&&t&&defs.has(e.target.value)){if(t.fields.length>=100)return status('Maximum 100 fields per template.');t.fields.push(newField(e.target.value));show()}else if(t&&['group','dedupe','omitNA'].includes(a)){t.fields[i][a]=e.target.type==='checkbox'?e.target.checked:e.target.value;preview()}});
 host.addEventListener('click',async e=>{const b=e.target.closest('[data-ct]');if(!b||saving)return;e.preventDefault();const t=template(),i=Number(b.dataset.i);switch(b.dataset.ct){case 'close':if(confirm('Close template editor? Unsaved changes will be discarded.'))close();break;case 'new':add(false);break;case 'duplicate':add(true);break;case 'delete':if(t&&confirm('Delete this custom template when you save?')){draft.templates=draft.templates.filter(x=>x!==t);if(draft.defaultId===t.id)draft.defaultId=STANDARD;current=draft.templates[0]?.id||'';show()}break;case 'up':move(i,i-1);break;case 'down':move(i,i+1);break;case 'remove':t.fields.splice(i,1);show();break;case 'save':try{const v=validate(draft);saving=true;host.querySelectorAll('button,input,select').forEach(n=>n.disabled=true);status('Saving…');await save(v);close()}catch(err){show();status(err.message||'Could not save templates.')}finally{saving=false}break}});
 host.addEventListener('dragstart',e=>{const row=e.target.closest('[data-ct-row]');if(row){drag=Number(row.dataset.ctRow);e.dataTransfer?.setData('text/plain',String(drag))}});
 host.addEventListener('dragover',e=>{if(drag>=0&&e.target.closest('[data-ct-row]'))e.preventDefault()});
 host.addEventListener('drop',e=>{const row=e.target.closest('[data-ct-row]');if(row&&drag>=0){e.preventDefault();const from=drag;drag=-1;move(from,Number(row.dataset.ctRow))}});
 host.addEventListener('dragend',()=>{drag=-1});show();
}
root.CopyTemplates={STANDARD,empty,validate,config,selected,options,format,mount,escape:esc};
})(globalThis);
