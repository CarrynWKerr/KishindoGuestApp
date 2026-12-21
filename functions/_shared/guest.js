import {
  beginTransaction,
  commitWrites,
  firestoreDocumentName,
  firestoreWrite,
  getDocument,
  writeDocument
} from './firestore.js';

const PIN_ATTEMPT_LIMIT = 10;
const PIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const GUEST_SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000;
const MAX_RESPONSE_BYTES = 500 * 1024;
const encoder = new TextEncoder();

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

export function errorResponse(error, operation) {
  if (error instanceof ApiError) return jsonResponse({ error: error.message }, error.status);
  console.error(`[guest-api] ${operation} failed`, error);
  return jsonResponse({ error: 'The guest service is temporarily unavailable.' }, 503);
}

export function assertSameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (origin) {
    try {
      if (new URL(origin).origin !== new URL(request.url).origin) {
        throw new ApiError(403, 'This request is not allowed.');
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(403, 'This request is not allowed.');
    }
  }
}

export async function parseJsonRequest(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) {
    throw new ApiError(415, 'A JSON request is required.');
  }
  try {
    return await request.json();
  } catch {
    throw new ApiError(400, 'The request body is invalid.');
  }
}

export function findBookingForPin(bookings, pin) {
  const digitsOnlyPin = pin.replace(/\D/g, '');
  for (const booking of bookings) {
    const expectedPrefix = String(booking.nbid || '').replace(/\D/g, '').slice(0, 4).padStart(4, '0');
    if (digitsOnlyPin.slice(0, 4) !== expectedPrefix) continue;
    for (const suite of booking.suites || []) {
      const storedPin = String(suite.pin || '').trim();
      if (storedPin === pin || storedPin.replace(/\D/g, '') === digitsOnlyPin) {
        return { booking, suite };
      }
    }
  }
  return null;
}

export function publicGuestSession(booking, suite) {
  return {
    booking: {
      nbid: booking.nbid,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      nights: booking.nights,
      guestCount: booking.guestCount,
      suites: [{
        name: suite.name,
        guestCount: suite.guestCount,
        bedConfig: suite.bedConfig
      }]
    },
    suite: suite.name,
    bedConfig: suite.bedConfig,
    nbid: booking.nbid
  };
}

export function validateGuestResponse(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ApiError(400, 'Guest form data must be an object.');
  }
  if (!data.response || typeof data.response !== 'object' || Array.isArray(data.response)) {
    throw new ApiError(400, 'Guest form data must be an object.');
  }
  if (encoder.encode(JSON.stringify(data.response)).byteLength > MAX_RESPONSE_BYTES) {
    throw new ApiError(413, 'Guest form data is too large.');
  }

  const response = {};
  for (const [key, value] of Object.entries(data.response)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key)) {
      throw new ApiError(400, 'Guest form contains an invalid field name.');
    }
    if (key !== 'nbid' && key !== 'suite' && key !== 'Status' && key !== 'updatedAt') {
      response[key] = value;
    }
  }
  return response;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

export async function consumePinAttempt(request, env) {
  const ipAddress = request.headers.get('CF-Connecting-IP') || 'unknown';
  const attemptId = await sha256Hex(ipAddress);
  const documentName = firestoreDocumentName('guestPinAttempts', attemptId);

  for (let attempt = 0; attempt < 4; attempt++) {
    const transaction = await beginTransaction(env);
    try {
      const document = await getDocument(env, 'guestPinAttempts', attemptId, transaction);
      const now = Date.now();
      const savedState = document?.data || {};
      const windowStartedAt = Number(savedState.windowStartedAt || 0);
      const count = now - windowStartedAt < PIN_ATTEMPT_WINDOW_MS
        ? Number(savedState.count || 0)
        : 0;
      if (count >= PIN_ATTEMPT_LIMIT) {
        throw new ApiError(429, 'Too many PIN attempts. Please wait 15 minutes and try again.');
      }

      const fields = {
        count: count + 1,
        windowStartedAt: count === 0 ? now : windowStartedAt,
        expiresAt: new Date(now + PIN_ATTEMPT_WINDOW_MS)
      };
      const precondition = document
        ? { updateTime: document.updateTime }
        : { exists: false };
      await commitWrites(env, [
        firestoreWrite(documentName, fields, undefined, precondition)
      ], transaction);
      return;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error.status !== 409 || attempt === 3) throw error;
    }
  }
}

export async function createGuestSession(request, env, booking, suite) {
  const sessionToken = randomToken();
  const sessionId = await sha256Hex(sessionToken);
  const expiresAt = new Date(Date.now() + GUEST_SESSION_LIFETIME_MS);
  await writeDocument(env, 'guestSessions', sessionId, {
    nbid: String(booking.nbid),
    suite: String(suite.name),
    expiresAt
  });
  return { sessionToken, expiresAt };
}

export async function requireGuestSession(request, env) {
  const match = /^Bearer ([A-Za-z0-9_-]{40,64})$/.exec(request.headers.get('Authorization') || '');
  if (!match) throw new ApiError(401, 'A valid guest session is required.');

  const sessionId = await sha256Hex(match[1]);
  const document = await getDocument(env, 'guestSessions', sessionId);
  const expiresAt = document?.data?.expiresAt;
  const expiresAtMs = expiresAt ? new Date(expiresAt).getTime() : NaN;
  if (!document || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw new ApiError(401, 'Your guest session has expired. Please enter your PIN again.');
  }
  return {
    nbid: String(document.data.nbid),
    suite: String(document.data.suite)
  };
}

export async function saveGuestResponse(env, session, response, isComplete) {
  const updatedAt = new Date().toISOString();
  const responseDocumentId = `${session.nbid}_${session.suite}`;
  const responseName = firestoreDocumentName('responses', responseDocumentId);
  const bookingName = firestoreDocumentName('bookings', session.nbid);

  for (let attempt = 0; attempt < 4; attempt++) {
    const transaction = await beginTransaction(env);
    try {
      const bookingDocument = await getDocument(env, 'bookings', session.nbid, transaction);
      if (!bookingDocument) throw new ApiError(404, 'This booking is no longer available.');
      const booking = bookingDocument.data;
      const suites = booking.suites || [];
      if (!suites.some(item => item.name === session.suite)) {
        throw new ApiError(403, 'This suite is no longer assigned to the booking.');
      }

      const updatedSuites = suites.map(item => item.name === session.suite
        ? { ...item, status: isComplete ? 'Complete' : 'Partial' }
        : item);
      await commitWrites(env, [
        firestoreWrite(responseName, {
          ...response,
          nbid: session.nbid,
          suite: session.suite,
          Status: isComplete ? 'Complete' : 'Partial',
          updatedAt
        }),
        firestoreWrite(bookingName, { suites: updatedSuites }, ['suites'], {
          updateTime: bookingDocument.updateTime
        })
      ], transaction);
      return { updatedAt };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error.status !== 409 || attempt === 3) throw error;
    }
  }
  throw new Error('The guest response could not be saved.');
}
