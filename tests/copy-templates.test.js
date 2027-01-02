import test from 'node:test';
import assert from 'node:assert/strict';
import '../common/copy-templates.js';
const C=globalThis.CopyTemplates;
const fields=[{key:'travel',label:'Arrival',scope:'suite'},{key:'dob',label:'Birth date',scope:'guest'},{key:'ref',label:'Reference',scope:'booking'}];
const rule=(key,label,group='booking')=>({key,label,group,dedupe:true,omitNA:true});
const template={id:'ct-example',name:'Arrival',fields:[rule('travel','Travel'),rule('dob','Birth dates','guest')]};
test('default is immutable standard, and new templates opt in',()=>{
 assert.equal(C.selected(C.empty()),null);
 const c=C.validate({version:1,defaultId:'standard',templates:[template]});
 assert.equal(C.selected(c),null);assert.equal(C.selected(c,'ct-example').name,'Arrival');
 assert.match(C.options(c,'ct-example'),/ct-example" selected/);
});
test('identical travel is consolidated, differing arrangements remain scoped',()=>{
 const both=[{suite:'A',value:'Airport\nTransfer'},{suite:'B',value:'Airport\nTransfer'}];
 const render=rows=>C.format(template,k=>k==='travel'?rows:[],fields,['A','B']);
 assert.equal(render(both),'— Travel:\n    • Airport\n    • Transfer');
 assert.equal(render([{suite:'A',value:'Airport'},{suite:'B',value:'Road'}]),'— Travel:\n    • A: Airport\n    • B: Road');
 assert.equal(render([{suite:'A',value:'Airport'},{suite:'B',value:'N/A'}]),'— Travel:\n    • A: Airport');
});
test('guest attribution remains even when values match; blanks and TBC are omitted',()=>{
 const result=C.format(template,k=>k==='travel'?[{suite:'A',value:'TBC'}]:[{suite:'A',guest:'Alex',value:'12 May'},{suite:'B',guest:'Jordan',value:'12 May'},{suite:'B',guest:'Sam',value:''}],fields,['A','B']);
 assert.equal(result,'— Birth dates:\n    • A / Alex: 12 May\n    • B / Jordan: 12 May');
});
test('order, headings, restricted keys, config validation and plain text',()=>{
 const t={...template,fields:[rule('ref','My reference'),rule('unknown','Private field'),...template.fields]};
 const output=C.format(t,k=>[{value:'<script>not markup</script>',suite:'A'}],fields,['A']);
 assert.ok(output.startsWith('— My reference:'));assert.ok(!output.includes('Private field'));assert.ok(C.escape(output).includes('&lt;script&gt;'));
 assert.throws(()=>C.validate({version:1,defaultId:'missing',templates:[template]}));
 assert.throws(()=>C.validate({version:1,defaultId:'standard',templates:[template,template]}));
});
