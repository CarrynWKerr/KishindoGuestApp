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
  console.error(`[api] ${operation} failed`, error);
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
  const digitsOnlyPin = String(pin || '').replace(/\D/g, '');
  if (digitsOnlyPin.length !== 7) return null;
  let found = null;
  for (const booking of bookings) {
    const expectedPrefix = String(booking.nbid || '').replace(/\D/g, '').slice(0, 4).padStart(4, '0');
    if (digitsOnlyPin.slice(0, 4) !== expectedPrefix) continue;
    for (const suite of booking.suites || []) {
      const storedPin = String(suite.pin || '').replace(/\D/g, '');
      if (storedPin !== digitsOnlyPin) continue;
      // Never guess which room the guest intended. An ambiguous PIN is invalid.
      if (found) return null;
      found = { booking, suite };
    }
  }
  return found;
}

export async function bookingsForPinPrefix(supabase, prefix) {
  const bookings = [];
  for (let offset = 0; ; offset += 500) {
    const {data, error} = await supabase.from('bookings').select('nbid, booking_data')
      .eq('pin_prefix', prefix).order('nbid').range(offset, offset + 499);
    if (error) throw error;
    bookings.push(...data.map(row => ({ ...row.booking_data, nbid: row.nbid })));
    if (data.length < 500) break;
  }
  return bookings;
}

export function publicGuestSession(booking, suite) {
  const suites = booking.suites || [];
  const explicitCount = Number(suite.guestCount);
  const overall = Number(booking.guestCount);
  const index = suites.findIndex(item => item.name === suite.name);
  const suiteCount = explicitCount > 0 && Number.isFinite(explicitCount)
    ? Math.min(4, Math.ceil(explicitCount))
    : Math.max(1, Math.min(4, overall > 0 && suites.length
      ? Math.floor(overall / suites.length) + (index >= 0 && index < overall % suites.length ? 1 : 0)
      : 1));
  return {
    booking: {
      nbid: booking.nbid,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      nights: booking.nights,
      guestCount: suiteCount,
      suites: [{
        name: suite.name,
        guestCount: suiteCount,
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

export async function consumePinAttempt(request, supabase) {
  const ipAddress = request.headers.get('CF-Connecting-IP') || 'unknown';
  const attemptId = await sha256Hex(ipAddress);
  const { data: allowed, error } = await supabase.rpc('consume_guest_pin_attempt', {
    p_ip_hash: attemptId
  });
  if (error) throw error;
  if (!allowed) {
    throw new ApiError(429, `Too many PIN attempts. Please wait ${PIN_ATTEMPT_WINDOW_MS / 60000} minutes and try again.`);
  }
}

export async function createGuestSession(supabase, booking, suite) {
  // Versioned tokens invalidate sessions issued before the duplicate-PIN fix.
  // The tag also binds the token to the exact suite PIN, so a PIN change
  // immediately invalidates that suite's previously issued sessions.
  const nonce = randomToken();
  const pin = String(suite.pin || '').replace(/\D/g, '');
  const tag = (await sha256Hex(nonce + ':' + pin)).slice(0, 12);
  const sessionToken = `v2_${nonce}_${tag}`;
  const sessionId = await sha256Hex(sessionToken);
  const expiresAt = new Date(Date.now() + GUEST_SESSION_LIFETIME_MS);
  const { error } = await supabase.rpc('create_guest_session', {
    p_token_hash: sessionId,
    p_nbid: String(booking.nbid),
    p_suite: String(suite.name),
    p_expires_at: expiresAt.toISOString()
  });
  if (error) throw error;
  return { sessionToken, expiresAt };
}

export async function requireGuestSession(request, supabase) {
  const match = /^Bearer (v2_([A-Za-z0-9_-]{43})_([0-9a-f]{12}))$/.exec(request.headers.get('Authorization') || '');
  if (!match) throw new ApiError(401, 'Your guest session has expired. Please enter your PIN again.');

  const sessionId = await sha256Hex(match[1]);
  const { data: session, error } = await supabase
    .from('guest_sessions')
    .select('nbid, suite, expires_at')
    .eq('token_hash', sessionId)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle();
  if (error) throw error;
  if (!session) {
    throw new ApiError(401, 'Your guest session has expired. Please enter your PIN again.');
  }
  const prefix = String(session.nbid).replace(/\D/g, '').slice(0, 4).padStart(4, '0');
  const bookings = await bookingsForPinPrefix(supabase, prefix);
  const booking = bookings.find(b => String(b.nbid) === String(session.nbid));
  const suite = booking?.suites?.find(s => s.name === session.suite);
  const pin = String(suite?.pin || '').replace(/\D/g, '');
  const current = findBookingForPin(bookings, pin);
  const tag = (await sha256Hex(match[2] + ':' + pin)).slice(0, 12);
  if (!current || String(current.booking.nbid) !== String(session.nbid) || current.suite.name !== session.suite || tag !== match[3]) {
    throw new ApiError(401, 'Your suite PIN has changed or is unavailable. Please sign in again or contact Reservations.');
  }
  return {
    nbid: String(session.nbid),
    suite: String(session.suite),
    booking: current.booking,
    suiteRecord: current.suite
  };
}

export async function saveGuestResponse(supabase, session, response, isComplete) {
  const { data: updatedAt, error } = await supabase.rpc('save_guest_response', {
    p_nbid: session.nbid,
    p_suite: session.suite,
    p_response: response,
    p_is_complete: isComplete
  });
  if (error) throw error;
  return { updatedAt };
}
