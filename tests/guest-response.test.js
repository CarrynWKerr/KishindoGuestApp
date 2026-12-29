import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { onRequestPost } from '../functions/api/guest/response.js';

test('saves guest responses without requiring notification credentials', async () => {
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  let savedResponse;
  console.info = () => {};
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/guest_sessions') {
      return Response.json({
        nbid: '1234',
        suite: 'Tibo',
        expires_at: new Date(Date.now() + 60_000).toISOString()
      });
    }
    if (url.pathname === '/rest/v1/bookings') {
      return Response.json([{nbid:'1234',booking_data:{nbid:'1234',suites:[{name:'Tibo',pin:'1234-567'}]}}]);
    }
    if (url.pathname === '/rest/v1/rpc/save_guest_response') {
      savedResponse = JSON.parse(options.body);
      return Response.json(new Date().toISOString());
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  try {
    const request = new Request('https://kishindo-guests.pages.dev/api/guest/response', {
      method: 'POST',
      headers: {
        Authorization: `Bearer v2_${'a'.repeat(43)}_${createHash('sha256').update('a'.repeat(43)+':1234567').digest('hex').slice(0,12)}`,
        'Content-Type': 'application/json',
        Origin: 'https://kishindo-guests.pages.dev'
      },
      body: JSON.stringify({
        response: {
          Guest1FullName: 'Alex Guest',
          nbid: 'overridden',
          suite: 'other-suite',
          Status: 'Complete',
          updatedAt: 'forged'
        },
        isComplete: true
      })
    });
    const response = await onRequestPost({
      request,
      env: {
        SUPABASE_URL: 'https://test-project.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
      }
    });

    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(typeof result.updatedAt, 'string');
    assert.equal(result.notificationSent, false);
    assert.equal(result.completion.status, 'Partial');
    assert.ok(result.completion.outstanding.some(item=>item.field==='Guest1DOB'));
    assert.deepEqual(savedResponse.p_response, { Guest1FullName: 'Alex Guest' });
    assert.equal(savedResponse.p_nbid, '1234');
    assert.equal(savedResponse.p_suite, 'Tibo');
    assert.equal(savedResponse.p_is_complete, false);
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  }
});

test('a pre-fix guest token and a token issued for a subsequently changed or ambiguous PIN are rejected',async()=>{
  const env={SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key'};
  const make=token=>new Request('https://test.example/api/guest/response',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({response:{Guest1FullName:'Synthetic Guest'}})});
  const original=globalThis.fetch;
  let writes=0;
  const nonce='a'.repeat(43);
  const tag=createHash('sha256').update(nonce+':1234567').digest('hex').slice(0,12);
  let suites=[{name:'Tibo',pin:'1234-999'}];
  globalThis.fetch=async input=>{
    const url=new URL(input);
    if(url.pathname==='/rest/v1/guest_sessions')return Response.json({nbid:'1234',suite:'Tibo',expires_at:new Date(Date.now()+60000).toISOString()});
    if(url.pathname==='/rest/v1/bookings')return Response.json([{nbid:'1234',booking_data:{suites}}]);
    if(url.pathname==='/rest/v1/rpc/save_guest_response'){writes++;return Response.json('2026-12-21');}
    throw new Error('Unexpected request');
  };
  try {
    assert.equal((await onRequestPost({request:make(nonce),env})).status,401);
    assert.equal((await onRequestPost({request:make(`v2_${nonce}_${tag}`),env})).status,401);
    suites=[{name:'Tibo',pin:'1234-567'},{name:'Ussuri',pin:'1234-567'}];
    assert.equal((await onRequestPost({request:make(`v2_${nonce}_${tag}`),env})).status,401);
    assert.equal(writes,0);
  }finally{globalThis.fetch=original;}
});

test('server marks a genuinely complete response Complete even when client sends isComplete false',async()=>{
 const originalFetch=globalThis.fetch,originalInfo=console.info;
 console.info=()=>{};
 const nonce='a'.repeat(43),tag=createHash('sha256').update(nonce+':1234567').digest('hex').slice(0,12);
 let saved;
 globalThis.fetch=async(input,options)=>{
   const url=new URL(input);
   if(url.pathname==='/rest/v1/guest_sessions')return Response.json({nbid:'1234',suite:'Tibo',expires_at:new Date(Date.now()+60000).toISOString()});
   if(url.pathname==='/rest/v1/bookings')return Response.json([{nbid:'1234',booking_data:{nbid:'1234',checkIn:'2027-04-01',checkOut:'2027-04-03',suites:[{name:'Tibo',pin:'1234-567',guestCount:1}]}}]);
   if(url.pathname==='/rest/v1/rpc/save_guest_response'){saved=JSON.parse(options.body);return Response.json(new Date().toISOString());}
   throw new Error('Unexpected request');
 };
 try{
   const request=new Request('https://test.example/api/guest/response',{method:'POST',headers:{Authorization:'Bearer v2_'+nonce+'_'+tag,'Content-Type':'application/json'},body:JSON.stringify({isComplete:false,response:{BookingAgency:'N/A',HasGuest2:'No',ReasonsForStay:['N/A'],ReasonsForStayOther:'N/A',EmergencyContactDetails:'N/A',InsuranceDetails:'N/A',AdditionalInformation:'N/A',HowDidYouHear:'N/A',InboundFlightNumber:'N/A',PrimaryEmail:'guest@example.com',CheckInDate:'2027-04-01',CheckOutDate:'2027-04-03',Guest1FullName:'Synthetic Guest',Guest1Type:'Adult',Guest1VisitedBefore:'No',Guest1DOB:'1970-01-01',Guest1Nationality:'Canadian',Guest1HasDiet:'No',Guest1HasMed:'No',RoomConfiguration:'King Bed',TransportMethod:['Transfer'],ArrivalDetails:'Transfer 10:00',DepartureDetails:'Return 09:00',CheckInTime:'14h00',InboundFlightUsed:'Yes',InboundAirline:'Example Airline',InboundFlightTime:'10:20',OutboundFlightUsed:'No',GuestContactNumbers:'+00 123456789'}})});
   const result=await onRequestPost({request,env:{SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key'}});
   assert.equal(result.status,200);
   assert.equal((await result.json()).completion.status,'Complete');
   assert.equal(saved.p_is_complete,true);
 }finally{globalThis.fetch=originalFetch;console.info=originalInfo;}
});

test('submitting partial guest information succeeds even if the optional email notification fails',async()=>{
 const originalFetch=globalThis.fetch,originalError=console.error;
 console.error=()=>{};
 const nonce='a'.repeat(43),tag=createHash('sha256').update(nonce+':1234567').digest('hex').slice(0,12);
 let saved;
 globalThis.fetch=async(input,options)=>{
  const url=new URL(input);
  if(url.pathname==='/rest/v1/guest_sessions')return Response.json({nbid:'1234',suite:'Tibo',expires_at:new Date(Date.now()+60000).toISOString()});
  if(url.pathname==='/rest/v1/bookings')return Response.json([{nbid:'1234',booking_data:{nbid:'1234',suites:[{name:'Tibo',pin:'1234-567',guestCount:1}]}}]);
  if(url.pathname==='/rest/v1/rpc/save_guest_response'){saved=JSON.parse(options.body);return Response.json(new Date().toISOString());}
  if(url.hostname==='api.resend.com')return new Response(null,{status:500});
  throw Error('Unexpected request');
 };
 try{
  const request=new Request('https://test.example/api/guest/response',{method:'POST',headers:{Authorization:'Bearer v2_'+nonce+'_'+tag,'Content-Type':'application/json'},body:JSON.stringify({submitted:true,isComplete:false,response:{Guest1FullName:'Synthetic Guest'}})});
  const response=await onRequestPost({request,env:{SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key',RESEND_API_KEY:'test-key',RESEND_FROM_EMAIL:'portal@example.com'}});
  assert.equal(response.status,200);
  const result=await response.json();
  assert.equal(result.ok,true);assert.equal(result.completion.status,'Partial');
  assert.equal(result.notificationSent,false);assert.match(result.notificationWarning,/answers were saved/);
  assert.equal(saved.p_is_complete,false);
  assert.deepEqual(saved.p_response,{Guest1FullName:'Synthetic Guest'});
 }finally{globalThis.fetch=originalFetch;console.error=originalError;}
});

test('background draft autosave persists the response without an email notification',async()=>{
 const originalFetch=globalThis.fetch;
 const nonce='a'.repeat(43),tag=createHash('sha256').update(nonce+':1234567').digest('hex').slice(0,12);
 let saved,notifications=0;
 globalThis.fetch=async(input,options)=>{
   const url=new URL(input);
   if(url.pathname==='/rest/v1/guest_sessions')return Response.json({nbid:'1234',suite:'Tibo',expires_at:new Date(Date.now()+60000).toISOString()});
   if(url.pathname==='/rest/v1/bookings')return Response.json([{nbid:'1234',booking_data:{nbid:'1234',suites:[{name:'Tibo',pin:'1234-567',guestCount:1}]}}]);
   if(url.pathname==='/rest/v1/rpc/save_guest_response'){saved=JSON.parse(options.body);return Response.json(new Date().toISOString());}
   if(url.hostname==='api.resend.com'){notifications++;return new Response(null,{status:200});}
   throw Error('Unexpected request');
 };
 try{
   const request=new Request('https://test.example/api/guest/response',{method:'POST',headers:{Authorization:'Bearer v2_'+nonce+'_'+tag,'Content-Type':'application/json'},body:JSON.stringify({submitted:false,response:{Guest1FullName:'Synthetic Guest'}})});
   const response=await onRequestPost({request,env:{SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key',RESEND_API_KEY:'test-key',RESEND_FROM_EMAIL:'portal@example.com'}});
   assert.equal(response.status,200);assert.equal((await response.json()).completion.status,'Partial');
   assert.equal(notifications,0);assert.equal(saved.p_response.Guest1FullName,'Synthetic Guest');
 }finally{globalThis.fetch=originalFetch;}
});
