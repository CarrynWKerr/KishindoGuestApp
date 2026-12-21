create table public.bookings (
  nbid text primary key check (length(nbid) > 0),
  pin_prefix text not null,
  check_in date,
  booking_data jsonb not null check (jsonb_typeof(booking_data) = 'object'),
  updated_at timestamptz not null default now()
);

create function public.prepare_booking()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  check_in_value text;
begin
  new.pin_prefix := lpad(left(regexp_replace(new.nbid, '[^0-9]', '', 'g'), 4), 4, '0');
  check_in_value := new.booking_data ->> 'checkIn';
  new.check_in := case when coalesce(check_in_value, '') = '' then null else check_in_value::date end;
  new.updated_at := now();
  return new;
end;
$$;

create trigger bookings_prepare
before insert or update of nbid, booking_data on public.bookings
for each row execute function public.prepare_booking();

create table public.responses (
  nbid text not null references public.bookings(nbid) on update cascade on delete cascade,
  suite text not null,
  response_data jsonb not null check (jsonb_typeof(response_data) = 'object'),
  status text not null check (status in ('Partial', 'Complete')),
  updated_at timestamptz not null default now(),
  primary key (nbid, suite)
);

create table public.staff_users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  name text not null,
  role text not null check (role in ('admin', 'anchor')),
  created_by text,
  created_at timestamptz not null default now()
);

create table public.guest_pin_attempts (
  ip_hash text primary key check (length(ip_hash) = 64),
  attempt_count integer not null check (attempt_count > 0),
  window_started_at timestamptz not null,
  expires_at timestamptz not null
);

create table public.guest_sessions (
  token_hash text primary key check (length(token_hash) = 64),
  nbid text not null references public.bookings(nbid) on update cascade on delete cascade,
  suite text not null,
  expires_at timestamptz not null
);

create index bookings_check_in_idx on public.bookings(check_in);
create index guest_sessions_expires_at_idx on public.guest_sessions(expires_at);
create index guest_pin_attempts_expires_at_idx on public.guest_pin_attempts(expires_at);

create or replace function public.current_staff_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.staff_users where id = (select auth.uid())
$$;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_staff_role() in ('admin', 'anchor'), false)
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.current_staff_role() = 'admin', false)
$$;

revoke all on function public.current_staff_role() from public, anon;
revoke all on function public.is_staff() from public, anon;
revoke all on function public.is_admin() from public, anon;
grant execute on function public.current_staff_role() to authenticated, service_role;
grant execute on function public.is_staff() to authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;

alter table public.bookings enable row level security;
alter table public.responses enable row level security;
alter table public.staff_users enable row level security;
alter table public.guest_pin_attempts enable row level security;
alter table public.guest_sessions enable row level security;

create policy "Staff can read bookings"
  on public.bookings for select to authenticated
  using (public.is_staff());
create policy "Staff can create bookings"
  on public.bookings for insert to authenticated
  with check (public.is_staff());
create policy "Staff can update bookings"
  on public.bookings for update to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy "Admins can delete bookings"
  on public.bookings for delete to authenticated
  using (public.is_admin());

create policy "Staff can read responses"
  on public.responses for select to authenticated
  using (public.is_staff());
create policy "Staff can create responses"
  on public.responses for insert to authenticated
  with check (public.is_staff());
create policy "Staff can update responses"
  on public.responses for update to authenticated
  using (public.is_staff()) with check (public.is_staff());
create policy "Admins can delete responses"
  on public.responses for delete to authenticated
  using (public.is_admin());

create policy "Staff can read their own profile or admins can read all"
  on public.staff_users for select to authenticated
  using (id = (select auth.uid()) or public.is_admin());

grant select, insert, update, delete on public.bookings, public.responses to authenticated;
grant select on public.staff_users to authenticated;
grant all on public.bookings, public.responses, public.staff_users,
  public.guest_pin_attempts, public.guest_sessions to service_role;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

create or replace function private.write_response(
  p_nbid text,
  p_suite text,
  p_response jsonb,
  p_is_complete boolean
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  booking_row public.bookings%rowtype;
  saved_at timestamptz := now();
  next_status text := case when p_is_complete then 'Complete' else 'Partial' end;
  response_data_value jsonb;
begin
  if jsonb_typeof(p_response) <> 'object' then
    raise exception 'Response must be a JSON object' using errcode = '22023';
  end if;

  select * into booking_row
  from public.bookings
  where nbid = p_nbid
  for update;
  if not found then
    raise exception 'This booking is no longer available' using errcode = 'P0002';
  end if;

  if not exists (
    select 1
    from jsonb_array_elements(coalesce(booking_row.booking_data -> 'suites', '[]'::jsonb))
      as suite_rows(assigned_suite)
    where suite_rows.assigned_suite ->> 'name' = p_suite
  ) then
    raise exception 'This suite is no longer assigned to the booking' using errcode = '42501';
  end if;

  response_data_value :=
    (p_response - array['nbid', 'suite', 'Status', 'updatedAt'])
    || jsonb_build_object(
      'nbid', p_nbid,
      'suite', p_suite,
      'Status', next_status,
      'updatedAt', saved_at
    );

  insert into public.responses (nbid, suite, response_data, status, updated_at)
  values (p_nbid, p_suite, response_data_value, next_status, saved_at)
  on conflict (nbid, suite) do update
    set response_data = excluded.response_data,
        status = excluded.status,
        updated_at = excluded.updated_at;

  update public.bookings
  set booking_data = jsonb_set(
    booking_row.booking_data,
    '{suites}',
    (
      select jsonb_agg(
        case when assigned_suite ->> 'name' = p_suite
          then assigned_suite || jsonb_build_object('status', next_status)
          else assigned_suite
        end
        order by suite_order
      )
      from jsonb_array_elements(coalesce(booking_row.booking_data -> 'suites', '[]'::jsonb))
        with ordinality as suite_rows(assigned_suite, suite_order)
    ),
    true
  ),
  updated_at = saved_at
  where nbid = p_nbid;

  return saved_at;
end;
$$;

revoke all on function private.write_response(text, text, jsonb, boolean) from public, anon, authenticated, service_role;

create or replace function public.save_guest_response(
  p_nbid text,
  p_suite text,
  p_response jsonb,
  p_is_complete boolean
)
returns timestamptz
language sql
security definer
set search_path = ''
as $$
  select private.write_response(p_nbid, p_suite, p_response, p_is_complete)
$$;

create or replace function public.save_staff_response(
  p_nbid text,
  p_suite text,
  p_response jsonb,
  p_is_complete boolean
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_staff() then
    raise exception 'Staff access is required' using errcode = '42501';
  end if;
  return private.write_response(p_nbid, p_suite, p_response, p_is_complete);
end;
$$;

create or replace function public.consume_guest_pin_attempt(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_count integer;
begin
  insert into public.guest_pin_attempts as attempts (
    ip_hash, attempt_count, window_started_at, expires_at
  )
  values (p_ip_hash, 1, now(), now() + interval '15 minutes')
  on conflict (ip_hash) do update set
    attempt_count = case
      when attempts.window_started_at <= now() - interval '15 minutes' then 1
      else attempts.attempt_count + 1
    end,
    window_started_at = case
      when attempts.window_started_at <= now() - interval '15 minutes' then now()
      else attempts.window_started_at
    end,
    expires_at = now() + interval '15 minutes'
  returning attempt_count into current_count;
  return current_count <= 10;
end;
$$;

create or replace function public.rename_booking_nbid(p_old_nbid text, p_booking_data jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_nbid text := p_booking_data ->> 'nbid';
begin
  if not public.is_staff() then
    raise exception 'Staff access is required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_booking_data) <> 'object' or coalesce(new_nbid, '') = '' then
    raise exception 'A valid booking is required' using errcode = '22023';
  end if;
  if p_old_nbid <> new_nbid and exists (select 1 from public.bookings where nbid = new_nbid) then
    raise exception 'A booking with the new NBID already exists' using errcode = '23505';
  end if;
  update public.bookings
  set nbid = new_nbid, booking_data = p_booking_data
  where nbid = p_old_nbid;
  if not found then
    raise exception 'The booking no longer exists' using errcode = 'P0002';
  end if;
end;
$$;

create or replace function public.clear_all_bookings()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access is required' using errcode = '42501';
  end if;
  delete from public.bookings;
end;
$$;

create or replace function public.create_guest_session(
  p_token_hash text,
  p_nbid text,
  p_suite text,
  p_expires_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.guest_sessions (token_hash, nbid, suite, expires_at)
  values (p_token_hash, p_nbid, p_suite, p_expires_at);
end;
$$;

revoke all on function public.save_guest_response(text, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.save_staff_response(text, text, jsonb, boolean) from public, anon;
revoke all on function public.consume_guest_pin_attempt(text) from public, anon, authenticated;
revoke all on function public.rename_booking_nbid(text, jsonb) from public, anon;
revoke all on function public.clear_all_bookings() from public, anon;
revoke all on function public.create_guest_session(text, text, text, timestamptz) from public, anon, authenticated;

grant execute on function public.save_guest_response(text, text, jsonb, boolean) to service_role;
grant execute on function public.save_staff_response(text, text, jsonb, boolean) to authenticated, service_role;
grant execute on function public.consume_guest_pin_attempt(text) to service_role;
grant execute on function public.rename_booking_nbid(text, jsonb) to authenticated, service_role;
grant execute on function public.clear_all_bookings() to authenticated, service_role;
grant execute on function public.create_guest_session(text, text, text, timestamptz) to service_role;
