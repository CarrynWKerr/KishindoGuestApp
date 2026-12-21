import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/api/staff/login-error.js';

const env = {
  SUPABASE_URL: 'https://test-project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
};
function request(email, origin = 'https://kishindo-guests.pages.dev') {
  return new Request('https://kishindo-guests.pages.dev/api/staff/login-error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'CF-Connecting-IP': '192.0.2.1' },
    body: JSON.stringify({ email })
  });
}

test('distinguishes a missing staff account and incorrect password with a server-side check', async () => {
  const previousFetch = globalThis.fetch;
  let allowed = true;
  let lookups = 0;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/rpc/consume_guest_pin_attempt') return Response.json(allowed);
    if (url.pathname === '/rest/v1/staff_users') {
      lookups++;
      assert.equal(url.searchParams.get('select'), 'id');
      return Response.json(url.searchParams.get('email') === 'eq.staff@example.com' ? [{ id: 'staff-id' }] : []);
    }
    throw new Error('Unexpected: ' + url.pathname);
  };
  try {
    const existing = await onRequestPost({ request: request('Staff@Example.com'), env });
    assert.equal(existing.status, 200);
    assert.deepEqual(await existing.json(), { message: 'Password is incorrect.' });
    const missing = await onRequestPost({ request: request('missing@example.com'), env });
    assert.equal(missing.status, 200);
    assert.deepEqual(await missing.json(), { message: 'Account does not exist.' });
    allowed = false;
    const blocked = await onRequestPost({ request: request('staff@example.com'), env });
    assert.equal(blocked.status, 429);
    assert.match((await blocked.json()).message, /Too many sign-in attempts/);
    assert.equal(lookups, 2);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('rejects invalid or cross-origin diagnostic requests before lookup', async () => {
  assert.equal((await onRequestPost({ request: request('invalid'), env })).status, 400);
  assert.equal((await onRequestPost({ request: request('staff@example.com', 'https://other.example.com'), env })).status, 403);
});
