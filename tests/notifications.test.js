import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NotificationDeliveryError,
  sendGuestEditNotification
} from '../functions/_shared/notifications.js';

test('sends a minimal form-save notification to Reservations', async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return new Response(null, { status: 200 });
  };

  try {
    await sendGuestEditNotification({
      RESEND_API_KEY: 'test-key',
      RESEND_FROM_EMAIL: 'Kishindo Portal <portal@example.com>'
    }, {
      nbid: '1234',
      suite: 'Tibo',
      isComplete: false,
      updatedAt: '2026-02-01T10:00:00.000Z',
      staffUrl: 'https://kishindo-guests.pages.dev/staff.html'
    });

    assert.equal(request.url, 'https://api.resend.com/emails');
    assert.equal(request.options.headers.Authorization, 'Bearer test-key');
    const body = JSON.parse(request.options.body);
    assert.deepEqual(body.to, ['reservations@kishindowild.com']);
    assert.match(body.subject, /NBID 1234/);
    assert.match(body.text, /Form status: In progress/);
    assert.doesNotMatch(body.text, /Guest1FullName|medical|dietary/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('reports missing Resend configuration and provider failures', async () => {
  await assert.rejects(
    sendGuestEditNotification({}, {
      nbid: '1234',
      suite: 'Tibo',
      isComplete: true,
      updatedAt: '2026-02-01T10:00:00.000Z',
      staffUrl: 'https://kishindo-guests.pages.dev/staff.html'
    }),
    NotificationDeliveryError
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 403 });
  try {
    await assert.rejects(
      sendGuestEditNotification({
        RESEND_API_KEY: 'test-key',
        RESEND_FROM_EMAIL: 'portal@example.com'
      }, {
        nbid: '1234',
        suite: 'Tibo',
        isComplete: true,
        updatedAt: '2026-02-01T10:00:00.000Z',
        staffUrl: 'https://kishindo-guests.pages.dev/staff.html'
      }),
      NotificationDeliveryError
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an explicitly submitted incomplete form is reported as Submitted — Partial, not Complete',async()=>{
 const originalFetch=globalThis.fetch;
 let message;
 globalThis.fetch=async(url,options)=>{message=JSON.parse(options.body);return new Response(null,{status:200});};
 try{
  await sendGuestEditNotification({RESEND_API_KEY:'test-key',RESEND_FROM_EMAIL:'portal@example.com'},{nbid:'1234',suite:'Tibo',isComplete:false,submitted:true,updatedAt:'2026-12-21',staffUrl:'https://example.com/staff.html'});
  assert.match(message.text,/Form status: Submitted — Partial/);
  assert.doesNotMatch(message.text,/medical|dietary|Guest1FullName/i);
 }finally{globalThis.fetch=originalFetch;}
});
