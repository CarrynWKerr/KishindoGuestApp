import { createClient } from '@supabase/supabase-js';
import { ApiError } from './guest.js';

export function createSupabaseAdmin(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Supabase server configuration is not set.');
  }
  return createClient(env.SUPABASE_URL.replace(/\/+$/, ''), env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false }
  });
}

export function getBearerToken(request) {
  const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(request.headers.get('Authorization') || '');
  if (!match) {
    throw new ApiError(401, 'A valid staff session is required.');
  }
  return match[1];
}

export async function requireStaff(request, env) {
  const client = createSupabaseAdmin(env);
  const token = getBearerToken(request);
  const { data: { user }, error: authError } = await client.auth.getUser(token);
  if (authError || !user) {
    throw new ApiError(401, 'Your staff session has expired. Please sign in again.');
  }

  const { data: staffUser, error: roleError } = await client
    .from('staff_users')
    .select('id, email, name, role')
    .eq('id', user.id)
    .maybeSingle();
  if (roleError) throw roleError;
  if (!staffUser || !['admin','anchor'].includes(staffUser.role)) {
    throw new ApiError(403, 'Staff access is required.');
  }
  return { client, user, staffUser };
}

export async function requireAdmin(request, env) {
  const session = await requireStaff(request, env);
  if (session.staffUser.role !== 'admin') throw new ApiError(403, 'Administrator access is required.');
  return session;
}
