import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { onRequestPost } from '../functions/api/guest/response.js';
import { encodeFirestoreFields } from '../functions/_shared/firestore.js';

test('saves guest responses when email notifications are not configured', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serviceAccount = {
    project_id: 'kishindo-reserve',
    client_email: 'test@kishindo-reserve.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
  const originalFetch = globalThis.fetch;
  const originalInfo = console.info;
  let firestoreWrites = 0;
  console.info = () => {};
  globalThis.fetch = async (url) => {
    const requestUrl = new URL(url);
    if (requestUrl.hostname === 'oauth2.googleapis.com') {
      return Response.json({ access_token: 'test-token', expires_in: 3600 });
    }
    if (requestUrl.pathname.endsWith(':beginTransaction')) {
      return Response.json({ transaction: 'test-transaction' });
    }
    if (requestUrl.pathname.endsWith(':commit')) {
      firestoreWrites += 1;
      return Response.json({});
    }
    if (requestUrl.pathname.includes('/guestSessions/')) {
      return Response.json({
        name: 'projects/kishindo-reserve/databases/(default)/documents/guestSessions/test',
        updateTime: new Date().toISOString(),
        fields: encodeFirestoreFields({
          nbid: '1234',
          suite: 'Tibo',
          expiresAt: new Date(Date.now() + 60_000)
        })
      });
    }
    if (requestUrl.pathname.includes('/bookings/1234')) {
      return Response.json({
        name: 'projects/kishindo-reserve/databases/(default)/documents/bookings/1234',
        updateTime: new Date().toISOString(),
        fields: encodeFirestoreFields({
          suites: [{ name: 'Tibo', status: 'Partial' }]
        })
      });
    }
    throw new Error(`Unexpected request: ${requestUrl}`);
  };

  try {
    const request = new Request('https://kishindo-guests.pages.dev/api/guest/response', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${'a'.repeat(43)}`,
        'Content-Type': 'application/json',
        Origin: 'https://kishindo-guests.pages.dev'
      },
      body: JSON.stringify({
        response: { Guest1FullName: 'Alex Guest' },
        isComplete: false
      })
    });
    const response = await onRequestPost({
      request,
      env: { FIREBASE_WORKER_SERVICE_ACCOUNT: JSON.stringify(serviceAccount) }
    });

    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(typeof result.updatedAt, 'string');
    assert.equal(result.notificationSent, false);
    assert.equal(firestoreWrites, 1);
  } finally {
    globalThis.fetch = originalFetch;
    console.info = originalInfo;
  }
});
