import {
  assertSameOrigin,
  errorResponse,
  jsonResponse,
  parseJsonRequest,
  requireGuestSession,
  validateGuestResponse,
  saveGuestResponse
} from '../../_shared/guest.js';
import { createSupabaseAdmin } from '../../_shared/supabase.js';
import {
  NotificationDeliveryError,
  sendGuestEditNotification
} from '../../_shared/notifications.js';

export async function onRequestGet({ request, env }) {
  try {
    assertSameOrigin(request);
    const supabase = createSupabaseAdmin(env);
    const session = await requireGuestSession(request, supabase);
    const { data, error } = await supabase
      .from('responses')
      .select('response_data')
      .eq('nbid', session.nbid)
      .eq('suite', session.suite)
      .maybeSingle();
    if (error) throw error;
    return jsonResponse({ response: data?.response_data || null });
  } catch (error) {
    return errorResponse(error, 'Guest response read');
  }
}

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request);
    const supabase = createSupabaseAdmin(env);
    const session = await requireGuestSession(request, supabase);
    const data = await parseJsonRequest(request);
    const response = validateGuestResponse(data);
    const result = await saveGuestResponse(supabase, session, response, data.isComplete === true);
    let notificationSent = false;
    if (env.RESEND_API_KEY && env.RESEND_FROM_EMAIL) {
      try {
        await sendGuestEditNotification(env, {
          nbid: session.nbid,
          suite: session.suite,
          isComplete: data.isComplete === true,
          updatedAt: result.updatedAt,
          staffUrl: new URL('/staff.html', request.url).href
        });
        notificationSent = true;
      } catch (error) {
        if (!(error instanceof NotificationDeliveryError)) throw error;
        console.error('[guest-api] saved guest response but could not notify Reservations', error.message);
        return jsonResponse({
          error: 'Your answers were saved, but Reservations could not be notified. Please retry or contact the lodge.',
          saved: true
        }, 502);
      }
    } else {
      console.info('[guest-api] saved guest response without email notification; Resend is not configured');
    }
    return jsonResponse({ ok: true, updatedAt: result.updatedAt, notificationSent });
  } catch (error) {
    return errorResponse(error, 'Guest response save');
  }
}
