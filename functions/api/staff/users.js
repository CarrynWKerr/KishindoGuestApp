import {
  ApiError,
  assertSameOrigin,
  errorResponse,
  jsonResponse,
  parseJsonRequest
} from '../../_shared/guest.js';
import { requireAdmin } from '../../_shared/supabase.js';

function validateStaffInput(data) {
  const name = typeof data.name === 'string' ? data.name.trim() : '';
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  const password = typeof data.password === 'string' ? data.password : '';
  const role = data.role;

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
  return { name, email, password, role };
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
      if (updateError) throw updateError;
      return jsonResponse({ staffUser });
    }

    const { data: created, error: createError } = await client.auth.admin.createUser({
      email: input.email,
      password: input.password,
      email_confirm: true,
      user_metadata: { name: input.name }
    });
    if (createError) {
      const message = createError.code === 'email_exists'
        ? 'An authentication account already exists for this email.'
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
      if (rollbackError) console.error('[staff-api] failed to roll back created auth user', rollbackError);
      throw insertError;
    }
    return jsonResponse({ staffUser }, 201);
  } catch (error) {
    return errorResponse(error, 'Staff user creation');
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
    return errorResponse(error, 'Staff user deletion');
  }
}
