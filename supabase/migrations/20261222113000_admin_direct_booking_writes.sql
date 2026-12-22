-- The current app sends normal Anchor booking edits through the role-checking
-- reservation API. Legacy/direct authenticated writes are Admin-only.
-- Applied to production after 20261222102000; no booking records are changed.
drop policy if exists "Staff can create bookings" on public.bookings;
drop policy if exists "Staff can update bookings" on public.bookings;
drop policy if exists "Admins can create bookings" on public.bookings;
drop policy if exists "Admins can update bookings" on public.bookings;
create policy "Admins can create bookings" on public.bookings for insert to authenticated
  with check (public.is_admin());
create policy "Admins can update bookings" on public.bookings for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- The current app renames through its server; secure the legacy RPC as well.
create or replace function public.rename_booking_nbid(p_old_nbid text, p_booking_data jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare new_nbid text := p_booking_data ->> 'nbid';
begin
  if not public.is_admin() then
    raise exception 'Administrator access is required for direct reservation changes' using errcode = '42501';
  end if;
  if jsonb_typeof(p_booking_data) <> 'object' or coalesce(new_nbid, '') = '' then
    raise exception 'A valid booking is required' using errcode = '22023';
  end if;
  if p_old_nbid <> new_nbid and exists (select 1 from public.bookings where nbid = new_nbid) then
    raise exception 'A booking with the new NBID already exists' using errcode = '23505';
  end if;
  update public.bookings set nbid = new_nbid, booking_data = p_booking_data where nbid = p_old_nbid;
  if not found then
    raise exception 'The booking no longer exists' using errcode = 'P0002';
  end if;
end;
$$;
