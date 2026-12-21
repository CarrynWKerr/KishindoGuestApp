import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestPost } from '../functions/api/staff/users.js';

test('rejects staff account creation without an authenticated admin session', async () => {
  const response = await onRequestPost({
    request: new Request('https://kishindo-guests.pages.dev/api/staff/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://kishindo-guests.pages.dev'
      },
      body: JSON.stringify({
        name: 'New Staff',
        email: 'new.staff@example.com',
        password: 'a-long-test-password',
        role: 'anchor'
      })
    }),
    env: {
      SUPABASE_URL: 'https://test-project.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
    }
  });

  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), {
    error: 'A valid staff session is required.'
  });
});

test('rejects staff account creation by an anchor', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async input => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') {
      return Response.json({
        id: 'anchor-id',
        email: 'anchor@example.com',
        app_metadata: {},
        user_metadata: {},
        aud: 'authenticated',
        created_at: new Date().toISOString()
      });
    }
    if (url.pathname === '/rest/v1/staff_users') {
      return Response.json({
        id: 'anchor-id',
        email: 'anchor@example.com',
        name: 'Anchor',
        role: 'anchor'
      });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };

  try {
    const response = await onRequestPost({
      request: new Request('https://kishindo-guests.pages.dev/api/staff/users', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer test-token',
          'Content-Type': 'application/json',
          Origin: 'https://kishindo-guests.pages.dev'
        },
        body: JSON.stringify({
          name: 'New Staff',
          email: 'new.staff@example.com',
          password: 'a-long-test-password',
          role: 'anchor'
        })
      }),
      env: {
        SUPABASE_URL: 'https://test-project.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key'
      }
    });

    assert.equal(response.status, 403);
    assert.deepEqual(await response.json(), {
      error: 'Administrator access is required.'
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
