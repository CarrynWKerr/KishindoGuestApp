import {
  ApiError,
  assertSameOrigin,
  jsonResponse,
  parseJsonRequest
} from '../../_shared/guest.js';
import { requireAdmin } from '../../_shared/supabase.js';

function validateStaffInput(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError(400, 'Enter valid team member details.');
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  const password = typeof data.password === 'string' ? data.password : '';
  const role = data.role;
  const allowUpdate = data.allowUpdate === true;

  if (!name || name.length > 120) {
    throw new ApiError(400, 'Enter a name of 1 to 120 characters.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ApiError(400, 'Enter a valid staff email address.');
  }
  if (password.length < 8) {
    throw new ApiError(400, 'Staff passwords must contain at least 8 characters.');
  }
  if (!['admin', 'anchor'].includes(role)) {
    throw new ApiError(400, 'Choose either the admin or anchor role.');
  }
  return { name, email, password, role, allowUpdate };
}

export async function onRequestPost({ request, env }) {
  try {
    assertSameOrigin(request);
    const { client, user: actor } = await requireAdmin(request, env);
    const input = validateStaffInput(await parseJsonRequest(request));
    const { data: existing, error: existingError } = await client
      .from('staff_users')
      .select('id, email')
      .eq('email', input.email)
      .maybeSingle();
    if (existingError) throw existingError;

    if (existing) {
      if (!input.allowUpdate) throw new ApiError(409, 'That team member already exists. Refresh the team list and explicitly confirm any update.');
      const { error: authError } = await client.auth.admin.updateUserById(existing.id, {
        password: input.password,
        user_metadata: { name: input.name }
      });
      if (authError) throw new ApiError(400, authError.message);

      const { data: staffUser, error: updateError } = await client
        .from('staff_users')
        .update({ name: input.name, role: input.role })
        .eq('id', existing.id)
        .select('id, email, name, role, created_by, created_at')
        .single();
      if (updateError) throw new ApiError(500, 'The password may have been changed, but the profile or role could not be updated. Refresh the team list and verify the account before retrying.');
      return jsonResponse({ staffUser });
    }

    const { data: created, error: createError } = await client.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { name: input.name }
    });
    if (createError) {
      const message = (['email_exists', 'user_already_exists'].includes(createError.code) || /already (registered|exists|in use)/i.test(createError.message || ''))
        ? 'An authentication account already exists for this email, but it has no team profile. Please check the existing account before retrying.'
        : createError.message;
      throw new ApiError(400, message);
    }
    if (!created.user) throw new Error('Supabase did not return the created staff user.');

    const { data: staffUser, error: insertError } = await client
      .from('staff_users')
      .insert({
        id: created.user.id,
        email: input.email,
        name: input.name,
        role: input.role,
        created_by: actor.email
      })
      .select('id, email, name, role, created_by, created_at')
      .single();
    if (insertError) {
      const { error: rollbackError } = await client.auth.admin.deleteUser(created.user.id);
      if (rollbackError) {
        console.error('[staff-api] team profile save and auth rollback failed', insertError.code, rollbackError.code);
        throw new ApiError(500, 'The login account was created, but team access could not be saved or rolled back. Please ask an administrator to check the account before retrying.');
      }
      console.error('[staff-api] team profile save failed; auth user rolled back', insertError.code);
      throw new ApiError(500, 'The login account could not be linked to the team profile. Creation was rolled back. Please retry or contact support if it continues.');
    }
    return jsonResponse({ staffUser }, 201);
  } catch (error) {
    return staffErrorResponse(error, 'Team member creation');
  }
}

export async function onRequestDelete({ request, env }) {
  try {
    assertSameOrigin(request);
    const { client, user: actor } = await requireAdmin(request, env);
    const email = new URL(request.url).searchParams.get('email')?.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, 'A valid staff email address is required.');
    }

    const { data: staffUser, error: lookupError } = await client
      .from('staff_users')
      .select('id, email')
      .eq('email', email)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (!staffUser) throw new ApiError(404, 'That staff account was not found.');
    if (staffUser.id === actor.id) throw new ApiError(400, 'You cannot remove your own staff access.');

    const { error } = await client.auth.admin.deleteUser(staffUser.id);
    if (error) throw error;
    return jsonResponse({ ok: true });
  } catch (error) {
    return staffErrorResponse(error, 'Team member deletion');
  }
}

function staffErrorResponse(error, operation) {
  if (error instanceof ApiError) return jsonResponse({ error: error.message }, error.status);
  const code = typeof error?.code === 'string' && /^[a-zA-Z0-9_]{1,40}$/.test(error.code) ? error.code : '';
  console.error('[staff-api]', operation, 'failed', code || 'unknown');
  if (code === '42501') return jsonResponse({ error: 'The database denied this staff operation. Check administrator permissions.' }, 403);
  if (code === '23505') return jsonResponse({ error: 'A team member with this email already exists. Refresh the team list.' }, 409);
  return jsonResponse({ error: operation + ' failed due to a staff service or database error' + (code ? ' (' + code + ')' : '') + '. Refresh the team list before retrying.' }, 503);
}
