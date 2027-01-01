import test from 'node:test';
import assert from 'node:assert/strict';
import '../common/email-clipboard.js';
const {payload,copy}=globalThis.ReservationEmailClipboard;
const sample='Dear Alex Morgan,\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\nRESERVATION DETAILS — FULLY PAID\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n  Reference:    TEST 123\n  Rooms:        Suite A & Suite B\n  Special note: <img src=x onerror=alert(1)>\n\nWarm wishes';
test('HTML includes email-safe border, typography, line breaks and aligned columns, with verbatim plain fallback',()=>{
 const {text,html}=payload(sample);
 assert.equal(text,sample);
 assert.match(html,/\<table role="presentation" width="100%"/);
 assert.match(html,/border:1px solid #8A573F/);
 assert.match(html,/padding:20px/);
 assert.match(html,/font-family:Monaco,Menlo,Consolas/);
 assert.match(html,/Dear Alex Morgan,<br><br>━━━━━━━━/);
 assert.match(html,/&nbsp;&nbsp;Reference:&nbsp;&nbsp;&nbsp;&nbsp;TEST 123/);
 assert.match(html,/Suite A &amp; Suite B/);
 assert.match(html,/&lt;img src=x onerror=alert\(1\)&gt;/);
 assert.doesNotMatch(html,/<img|<script|<iframe/i);
});
test('modern clipboard receives one item with both HTML and original plain text',async()=>{
 let items;class ClipboardItem{constructor(v){this.data=v}}
 await copy(sample,{Blob,ClipboardItem,navigator:{clipboard:{write:async value=>{items=value},writeText:()=>assert.fail('must not copy plain text alone')}}});
 assert.equal(items.length,1);
 assert.equal(await items[0].data['text/plain'].text(),sample);
 assert.equal(await items[0].data['text/html'].text(),payload(sample).html);
});
test('when modern rich clipboard is blocked, legacy copy supplies both formats and restores selection',async()=>{
 let listener,data={},removed=false,restored=false;
 const old={cloneRange:()=>old};const selection={rangeCount:1,getRangeAt:()=>old,removeAllRanges(){},addRange(range){if(range===old)restored=true}};
 const doc={body:{appendChild(){}},getSelection:()=>selection,createElement:()=>({style:{},setAttribute(){},remove(){removed=true}}),createRange:()=>({selectNodeContents(){}}),addEventListener:(_,fn)=>listener=fn,removeEventListener:()=>listener=null,execCommand(name){assert.equal(name,'copy');listener({clipboardData:{setData:(k,v)=>data[k]=v},preventDefault(){}});return true}};
 await copy(sample,{Blob,ClipboardItem:class{},navigator:{clipboard:{write:async()=>{throw Error('blocked')}}},document:doc});
 assert.equal(data['text/plain'],sample);assert.equal(data['text/html'],payload(sample).html);assert.equal(listener,null);assert.equal(removed,true);assert.equal(restored,true);
});
test('failure is explicit rather than falsely claiming formatted copy; blank input rejected',async()=>{
 await assert.rejects(copy(sample,{}),/Formatted copy was blocked/);
 await assert.rejects(copy('  ',{}),/There is no email/);
});
