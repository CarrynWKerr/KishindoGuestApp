import {
  ApiError,
  assertSameOrigin,
  consumePinAttempt,
  createGuestSession,
  errorResponse,
  jsonResponse,
  parseJsonRequest,
  publicGuestSession,
  findBookingForPin,
  bookingsForPinPrefix
} from '../../_shared/guest.js';
import { createSupabaseAdmin } from '../../_shared/supabase.js';

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request);
    const data = await parseJsonRequest(request);
    const pin = typeof data.pin === 'string' ? data.pin.trim() : '';
    if (!/^\d{4}-\d{3}$/.test(pin)) {
      throw new ApiError(400, 'Enter a PIN in the format 1234-567.');
    }

    const supabase = createSupabaseAdmin(env);
    await consumePinAttempt(request, supabase);
    const bookings = await bookingsForPinPrefix(supabase, pin.slice(0, 4));
    const match = findBookingForPin(bookings, pin);
    if (!match) {
      throw new ApiError(401, 'Invalid PIN. Check your welcome email or contact Reservations.');
    }

    const session = await createGuestSession(supabase, match.booking, match.suite);
    return jsonResponse({
      ...publicGuestSession(match.booking, match.suite),
      guestToken: session.sessionToken,
      expiresAt: session.expiresAt.toISOString()
    });
  } catch (error) {
    return errorResponse(error, 'PIN verification');
  }
}
