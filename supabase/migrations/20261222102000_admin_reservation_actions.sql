-- Enforce the role boundary for direct authenticated database requests as
-- well as the server-side reservation API. No production records are changed.
create or replace function public.guard_anchor_reservation_actions()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  prior jsonb := '{}'::jsonb;
  previous_imports jsonb;
  proposed_imports jsonb;
begin
  -- Guest/service-role writes and administrators use their existing authorization.
  if public.current_staff_role() is distinct from 'anchor' then
    return new;
  end if;
  if tg_op = 'UPDATE' then prior := old.booking_data; end if;

  if (coalesce(new.booking_data ->> 'stage', '') ~* 'cancel') is distinct from
     (coalesce(prior ->> 'stage', '') ~* 'cancel') then
    raise exception 'Cancelling or restoring reservations is restricted to Administrators only' using errcode='42501';
  end if;

  select coalesce(jsonb_agg(entry order by ord), '[]'::jsonb) into previous_imports
    from jsonb_array_elements(case when jsonb_typeof(prior -> 'auditLog')='array'
      then prior -> 'auditLog' else '[]'::jsonb end) with ordinality as entries(entry,ord)
    where coalesce(entry ->> 'action','') ~* '(nightsbridge|import)';
  select coalesce(jsonb_agg(entry order by ord), '[]'::jsonb) into proposed_imports
    from jsonb_array_elements(case when jsonb_typeof(new.booking_data -> 'auditLog')='array'
      then new.booking_data -> 'auditLog' else '[]'::jsonb end) with ordinality as entries(entry,ord)
    where coalesce(entry ->> 'action','') ~* '(nightsbridge|import)';
  if (new.booking_data ->> 'importedBy') is distinct from (prior ->> 'importedBy')
      or previous_imports is distinct from proposed_imports then
    raise exception 'NightsBridge imports are restricted to Administrators only' using errcode='42501';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_anchor_reservation_actions on public.bookings;
create trigger guard_anchor_reservation_actions before insert or update on public.bookings
for each row execute function public.guard_anchor_reservation_actions();

-- Anchor staff view responses; guest sessions write their own suite responses
-- through the existing trusted guest service. Imported writes require Admin.
drop policy if exists "Staff can create responses" on public.responses;
drop policy if exists "Staff can update responses" on public.responses;
drop policy if exists "Admins can create responses" on public.responses;
drop policy if exists "Admins can update responses" on public.responses;
create policy "Admins can create responses" on public.responses for insert to authenticated
  with check (public.is_admin());
create policy "Admins can update responses" on public.responses for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

create or replace function public.save_staff_response(
  p_nbid text, p_suite text, p_response jsonb, p_is_complete boolean
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access is required to change guest responses through the staff database interface' using errcode='42501';
  end if;
  return private.write_response(p_nbid, p_suite, p_response, p_is_complete);
end;
$$;
