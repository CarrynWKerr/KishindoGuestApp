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
    const { data: rows, error } = await supabase
      .from('bookings')
      .select('nbid, booking_data')
      .eq('pin_prefix', pin.slice(0, 4));
    if (error) throw error;
    const match = findBookingForPin(rows.map(row => ({
      ...row.booking_data,
      nbid: row.booking_data.nbid ?? row.nbid
    })), pin);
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
