import {
  ApiError,
  assertSameOrigin,
  consumePinAttempt,
  createGuestSession,
  errorResponse,
  jsonResponse,
  parseJsonRequest,
  publicGuestSession,
  findBookingForPin
} from '../../_shared/guest.js';
import { listDocuments } from '../../_shared/firestore.js';

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request);
    const data = await parseJsonRequest(request);
    const pin = typeof data.pin === 'string' ? data.pin.trim() : '';
    if (!/^\d{4}-\d{3}$/.test(pin)) {
      throw new ApiError(400, 'Enter a PIN in the format 1234-567.');
    }

    await consumePinAttempt(request, env);
    const bookings = await listDocuments(env, 'bookings');
    const match = findBookingForPin(bookings.map(document => ({
      ...document.data,
      nbid: document.data.nbid ?? document.id
    })), pin);
    if (!match) {
      throw new ApiError(401, 'Invalid PIN. Check your welcome email or contact Reservations.');
    }

    const session = await createGuestSession(request, env, match.booking, match.suite);
    return jsonResponse({
      ...publicGuestSession(match.booking, match.suite),
      guestToken: session.sessionToken,
      expiresAt: session.expiresAt.toISOString()
    });
  } catch (error) {
    return errorResponse(error, 'PIN verification');
  }
}
