import test from 'node:test';
import assert from 'node:assert/strict';
import {onRequestGet,onRequestPost} from '../functions/api/staff/reservations.js';
const env={SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key'};
const url='https://example.test/api/staff/reservations';
const request=(body,token='test-token')=>new Request(url,{
  method:body?'POST':'GET',
  headers:{...(token?{Authorization:'Bearer '+token}:{}),Origin:'https://example.test',...(body?{'Content-Type':'application/json'}:{})},
  ...(body?{body:JSON.stringify(body)}:{})
});
const booking={nbid:'98765432',stage:'Confirmed',suites:[{name:'Tibo'}]};
const version='2026-12-22T08:00:00.000Z';
function mock(role,old={...booking},options={}){
  const writes=[];let requests=0;
  globalThis.fetch=async(input,init={})=>{
    const u=new URL(input);
    if(u.pathname==='/auth/v1/user')return Response.json({id:'synthetic-id',email:'user@example.com',aud:'authenticated',app_metadata:{},user_metadata:{}});
    if(u.pathname==='/rest/v1/staff_users')return Response.json({id:'synthetic-id',role,email:'user@example.com',name:'Synthetic User'});
    const method=init.method||'GET';
    if(u.pathname==='/rest/v1/bookings'&&method==='GET'){
      requests++;
      return Response.json(old?[{booking_data:old,updated_at:version}]:[]);
    }
    if(u.pathname==='/rest/v1/responses'&&method==='GET')return Response.json(options.response?[{response_data:options.response,updated_at:version}]:[]);
    if(['/rest/v1/bookings','/rest/v1/responses'].includes(u.pathname)){
      writes.push({method,path:u.pathname,search:u.search,body:JSON.parse(init.body)});
      if(options.conflict)return Response.json([]);
      return Response.json([{nbid:booking.nbid,updated_at:version}]);
    }
    throw Error('Unexpected request: '+u.pathname);
  };
  return {writes,get requests(){return requests;}};
}
test('server denies unauthenticated and anchor import operations before accessing or writing booking data',async()=>{
 const original=globalThis.fetch;
 try{
   const noAuth=await onRequestGet({request:request(null,''),env});assert.equal(noAuth.status,401);
   const m=mock('anchor');
   assert.equal((await onRequestGet({request:request(null),env})).status,403);
   for(const body of [{action:'import-insert',bookings:[booking]},{action:'import-booking',booking,version},{action:'import-response',nbid:booking.nbid,suite:'Tibo',response:{Guest1Nationality:'Canadian'},version:null}]){
     const r=await onRequestPost({request:request(body),env});assert.equal(r.status,403);assert.match((await r.json()).error,/Administrators only/);
   }
   assert.equal(m.writes.length,0);assert.equal(m.requests,0);
 }finally{globalThis.fetch=original;}
});

test('server rejects cancelling or restoring through normal save, including NBID changes and newly cancelled bookings',async()=>{
 const original=globalThis.fetch;
 try{
   for(const [old,next] of [[booking,{...booking,stage:'Cancelled'}],[{...booking,stage:'Cancelled'},booking],[null,{...booking,stage:'Cancelled'}]]){
     const m=mock('anchor',old);
     const r=await onRequestPost({request:request({action:'save-booking',booking:next,oldNbid:booking.nbid}),env});
     assert.equal(r.status,403);assert.match((await r.json()).error,/Cancelling or restoring/);
     assert.equal(m.writes.length,0);
   }
   let m=mock('anchor',booking);
   const result=await onRequestPost({request:request({action:'save-booking',booking:{...booking,importedBy:'example@test.com'}}),env});
   assert.equal(result.status,403);assert.equal(m.writes.length,0);
   m=mock('anchor',booking);
   const ordinary=await onRequestPost({request:request({action:'save-booking',booking:{...booking,stage:'Fully Paid'}}),env});
   assert.equal(ordinary.status,200);assert.equal(m.writes.length,1);
   assert.match(m.writes[0].search,/updated_at=eq/);
 }finally{globalThis.fetch=original;}
});
test('administrator can cancel, restore and perform all version-guarded import writes',async()=>{
 const original=globalThis.fetch;
 try{
   const m=mock('admin',booking);
   for(const body of [{action:'save-booking',booking:{...booking,stage:'Cancelled'}},
     {action:'import-insert',bookings:[booking]},
     {action:'import-booking',booking,version},
     {action:'import-response',nbid:booking.nbid,suite:'Tibo',response:{Guest1Nationality:'Canadian'},version,isComplete:false}]){
      const r=await onRequestPost({request:request(body),env});
      const value=await r.json();assert.equal(r.status,200,JSON.stringify(value));
   }
   assert.equal(m.writes.length,4);
   assert.match(m.writes[2].search,/updated_at=eq/);
   assert.match(m.writes[3].search,/updated_at=eq/);
   const restored=mock('admin',{...booking,stage:'Cancelled'});
   const r=await onRequestPost({request:request({action:'save-booking',booking}),env});assert.equal(r.status,200);assert.equal(restored.writes.length,1);
 }finally{globalThis.fetch=original;}
});
test('server rejects optimistic import conflicts and preserves earlier data',async()=>{
 const original=globalThis.fetch;
 try{
  const m=mock('admin',booking,{conflict:true});
  for(const body of [{action:'import-booking',booking,version},{action:'import-response',nbid:booking.nbid,suite:'Tibo',response:{},version}]){
   const r=await onRequestPost({request:request(body),env});assert.equal(r.status,409);
  }
  assert.equal(m.writes.length,2);
 }finally{globalThis.fetch=original;}
});

test('staff cannot create over-capacity rooms or contradictory counts; a four-adult Ussuri allocation is valid',async()=>{
 const original=globalThis.fetch;
 try{
  const m=mock('anchor',null);
  for(const suite of [{name:'Guide',guestCount:3,adultCount:3,childCount:0},{name:'Zaria',guestCount:4,adultCount:2,childCount:2},{name:'Tibo',guestCount:4,adultCount:3,childCount:0}]){
   const r=await onRequestPost({request:request({action:'save-booking',booking:{...booking,suites:[suite]}}),env});
   assert.equal(r.status,400);
  }
  assert.equal(m.writes.length,0);
  const r=await onRequestPost({request:request({action:'save-booking',booking:{...booking,suites:[{name:'Ussuri',guestCount:4,adultCount:4,childCount:0}]}}),env});
  assert.equal(r.status,200);assert.equal(m.writes.length,1);
 }finally{globalThis.fetch=original;}
});

test('guest edit is admin-only, merges only changed fields and rejects stale versions',async()=>{
 const original=globalThis.fetch;
 try{
  const body={action:'edit-response',nbid:booking.nbid,suite:'Tibo',version,patch:{Guest1Nationality:'Canadian'}};
  let m=mock('anchor',booking,{response:{Guest1FullName:'Synthetic Guest'}});let r=await onRequestPost({request:request(body),env});assert.equal(r.status,403);assert.equal(m.writes.length,0);
  m=mock('admin',booking,{response:{Guest1FullName:'Synthetic Guest',Guest1MedicalConditions:'Synthetic existing detail'}});r=await onRequestPost({request:request(body),env});
  assert.equal(r.status,200,JSON.stringify(await r.json()));assert.equal(m.writes.length,1);assert.equal(m.writes[0].body.response_data.Guest1FullName,'Synthetic Guest');assert.equal(m.writes[0].body.response_data.Guest1MedicalConditions,'Synthetic existing detail');assert.equal(m.writes[0].body.response_data.Guest1Nationality,'Canadian');assert.match(m.writes[0].search,/updated_at=eq/);
  m=mock('admin',booking,{response:{Guest1FullName:'Synthetic Guest'}});r=await onRequestPost({request:request({...body,version:'2026-12-01T00:00:00Z'}),env});assert.equal(r.status,409);assert.equal(m.writes.length,0);
  m=mock('admin',booking,{response:{Guest1FullName:'Synthetic Guest'}});r=await onRequestPost({request:request({...body,patch:{nbid:'other'}}),env});assert.equal(r.status,400);assert.equal(m.writes.length,0);
  m=mock('admin',booking);r=await onRequestPost({request:request({...body,version:null}),env});assert.equal(r.status,200);assert.equal(m.writes[0].method,'POST');
 }finally{globalThis.fetch=original;}
});
