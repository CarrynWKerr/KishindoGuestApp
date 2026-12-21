import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ApiError,
  findBookingForPin,
  publicGuestSession,
  validateGuestResponse
} from '../functions/_shared/guest.js';

test('finds a booking suite by its formatted PIN', () => {
  const bookings = [{
    nbid: '1234',
    suites: [
      { name: 'Tibo', pin: '1234-567' },
      { name: 'Ussuri', pin: '1234-890' }
    ]
  }];

  assert.deepEqual(findBookingForPin(bookings, '1234-890'), {
    booking: bookings[0],
    suite: bookings[0].suites[1]
  });
  assert.equal(findBookingForPin(bookings, '1111-890'), null);
  assert.equal(findBookingForPin([{
    ...bookings[0],
    nbid: '4321'
  }], '1234-567'), null);
});

test('returns only public booking and suite details after PIN validation', () => {
  const booking = {
    nbid: '1234',
    checkIn: '2026-01-01',
    checkOut: '2026-01-03',
    nights: 2,
    guestCount: 2,
    contactEmail: 'private@example.com',
    suites: [{ name: 'Tibo', pin: '1234-567' }]
  };
  const session = publicGuestSession(booking, booking.suites[0]);

  assert.deepEqual(session.booking, {
    nbid: '1234',
    checkIn: '2026-01-01',
    checkOut: '2026-01-03',
    nights: 2,
    guestCount: 2,
    suites: [{ name: 'Tibo', guestCount: 2, bedConfig: undefined }]
  });
  assert.equal(JSON.stringify(session).includes(booking.contactEmail), false);
  assert.equal(JSON.stringify(session).includes('1234-567'), false);
});

test('does not allow guests to override server-owned response fields', () => {
  assert.deepEqual(validateGuestResponse({
    response: {
      Guest1FullName: 'Alex Guest',
      nbid: 'another-booking',
      suite: 'another-suite',
      Status: 'Complete',
      updatedAt: 'not-server-controlled'
    }
  }), {
    Guest1FullName: 'Alex Guest'
  });
});

test('rejects malformed or oversized guest response data', () => {
  assert.throws(() => validateGuestResponse({ response: [] }), ApiError);
  assert.throws(() => validateGuestResponse({
    response: { field: 'x'.repeat(500 * 1024) }
  }), error => error instanceof ApiError && error.status === 413);
});

import { onRequestPost as verifyGuestPin } from '../functions/api/guest/verify-pin.js';

test('guest PIN API completes lookup and creates an authenticated suite session', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname === '/rest/v1/rpc/consume_guest_pin_attempt') return Response.json(true);
    if (url.pathname === '/rest/v1/bookings') {
      assert.equal(url.searchParams.get('pin_prefix'),'eq.1234');
      return Response.json([{nbid:'12340001',booking_data:{nbid:'12340001',checkIn:'2027-01-01',checkOut:'2027-01-03',guestCount:2,suites:[{name:'Tibo',pin:'1234-567',guestCount:2,bedConfig:'King Bed'}]}}]);
    }
    if (url.pathname === '/rest/v1/rpc/create_guest_session') {
      const body = JSON.parse(options.body);
      assert.equal(body.p_nbid,'12340001');
      assert.equal(body.p_suite,'Tibo');
      assert.match(body.p_token_hash,/^[0-9a-f]{64}$/);
      return Response.json(null);
    }
    throw new Error('Unexpected API path');
  };
  try {
    const env={SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key'};
    const makeRequest=pin=>new Request('https://test.example/api/guest/verify-pin',{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://test.example','CF-Connecting-IP':'192.0.2.1'},body:JSON.stringify({pin})});
    const result=await verifyGuestPin({request:makeRequest('1234-567'),env});
    assert.equal(result.status,200);
    const data=await result.json();
    assert.equal(data.nbid,'12340001'); assert.equal(data.suite,'Tibo');
    assert.match(data.guestToken,/^v2_[A-Za-z0-9_-]{43}_[0-9a-f]{12}$/);
    assert.deepEqual(calls,['/rest/v1/rpc/consume_guest_pin_attempt','/rest/v1/bookings','/rest/v1/rpc/create_guest_session']);
    calls.length=0;
    const invalid=await verifyGuestPin({request:makeRequest('1234-568'),env});
    assert.equal(invalid.status,401);
    assert.match((await invalid.json()).error,/Invalid PIN/);
    assert.deepEqual(calls,['/rest/v1/rpc/consume_guest_pin_attempt','/rest/v1/bookings']);
  } finally {
    globalThis.fetch=originalFetch;
  }
});

test('guest session exposes suite guest count only, even for legacy multi-suite bookings with no suite count', () => {
  const booking={nbid:'12345678',guestCount:4,suites:[{name:'Tibo'},{name:'Ussuri'}]};
  const second=publicGuestSession(booking,booking.suites[1]);
  assert.equal(second.booking.guestCount,2);
  assert.deepEqual(second.booking.suites.map(s=>[s.name,s.guestCount]),[['Ussuri',2]]);
  booking.suites[1].guestCount=3;
  assert.equal(publicGuestSession(booking,booking.suites[1]).booking.guestCount,3);
  assert.equal(JSON.stringify(second).includes('Tibo'),false);
});

test('ambiguous PIN is rejected within the same booking and across bookings with the same prefix', () => {
  const first={nbid:'12340001',suites:[{name:'Tibo',pin:'1234-321'},{name:'Ussuri',pin:'1234-321'},{name:'Zaria',pin:'1234-654'}]};
  assert.equal(findBookingForPin([first],'1234-321'),null);
  assert.equal(findBookingForPin([first],'1234-654').suite.name,'Zaria');
  const other={nbid:'12340002',suites:[{name:'Guide',pin:'1234-654'}]};
  assert.equal(findBookingForPin([first,other],'1234-654'),null);
});

test('production PIN lookup does not create a guest session when two suites share a PIN',async()=>{
  const originalFetch=globalThis.fetch;
  let sessionCalls=0;
  globalThis.fetch=async input=>{
    const url=new URL(input);
    if(url.pathname==='/rest/v1/rpc/consume_guest_pin_attempt')return Response.json(true);
    if(url.pathname==='/rest/v1/bookings')return Response.json([{nbid:'12340001',booking_data:{suites:[{name:'Tibo',pin:'1234-321'},{name:'Ussuri',pin:'1234-321'}]}}]);
    if(url.pathname==='/rest/v1/rpc/create_guest_session'){sessionCalls++;return Response.json(null);}
    throw new Error('Unexpected request');
  };
  try {
    const env={SUPABASE_URL:'https://test-project.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-service-role-key'};
    const request=new Request('https://test.example/api/guest/verify-pin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:'1234-321'})});
    const response=await verifyGuestPin({request,env});
    assert.equal(response.status,401);
    assert.equal(sessionCalls,0);
  }finally{globalThis.fetch=originalFetch;}
});
