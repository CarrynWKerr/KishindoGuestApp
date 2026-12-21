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
    suites: [{ name: 'Tibo', guestCount: undefined, bedConfig: undefined }]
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
