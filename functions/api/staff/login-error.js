import { ApiError, assertSameOrigin, jsonResponse, parseJsonRequest } from '../../_shared/guest.js';
import { createSupabaseAdmin } from '../../_shared/supabase.js';

// The staff portal distinguishes an unregistered staff email from an incorrect
// password. Return only a generic account status, never a staff record.
export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request);
    const data = await parseJsonRequest(request);
    const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, 'Enter a valid email address.');
    }

    const client = createSupabaseAdmin(env);
    // Reuse the database's atomic rolling attempt limiter, with a separate
    // namespace so failed staff sign-ins cannot consume guests' PIN attempts.
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('staff-login-error:' + ip));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const { data: allowed, error: limitError } = await client.rpc('consume_guest_pin_attempt', { p_ip_hash: hash });
    if (limitError) throw limitError;
    if (allowed !== true) {
      return jsonResponse({ message: 'Too many sign-in attempts. Please wait 15 minutes and try again.' }, 429);
    }

    const { data: account, error } = await client
      .from('staff_users')
      .select('id')
      .eq('email', email)
      .maybeSingle();
    if (error) throw error;
    return jsonResponse({ message: account ? 'Password is incorrect.' : 'Account does not exist.' });
  } catch (error) {
    if (error instanceof ApiError) return jsonResponse({ message: error.message }, error.status);
    console.error('[staff-api] Login diagnostic failed', error?.code || error?.name || 'unknown error');
    return jsonResponse({ message: 'Email address or password is incorrect.' }, 503);
  }
}
