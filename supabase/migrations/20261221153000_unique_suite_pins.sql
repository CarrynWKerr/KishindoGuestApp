-- Optional database-level enforcement for concurrent staff imports and edits.
-- Apply after any pre-existing duplicate PINs have been removed. This migration
-- deliberately fails atomically if duplicates exist; it never changes bookings.
begin;
lock table public.bookings in share row exclusive mode;

create table private.suite_pin_claims (
  pin text primary key check (pin ~ '^[0-9]{7}$'),
  nbid text not null,
  suite text not null,
  unique (nbid, suite)
);
revoke all on private.suite_pin_claims from public, anon, authenticated;

-- Claim all current usable PINs. The unique index also catches collisions
-- between distinct NBIDs that share their four-digit prefix.
insert into private.suite_pin_claims (pin, nbid, suite)
select regexp_replace(coalesce(s.value ->> 'pin', ''), '[^0-9]', '', 'g'),
       b.nbid, s.value ->> 'name'
from public.bookings b
cross join lateral jsonb_array_elements(coalesce(b.booking_data -> 'suites', '[]'::jsonb)) s(value)
where regexp_replace(coalesce(s.value ->> 'pin', ''), '[^0-9]', '', 'g') ~ '^[0-9]{7}$'
  and left(regexp_replace(coalesce(s.value ->> 'pin', ''), '[^0-9]', '', 'g'), 4) = b.pin_prefix;

create function private.sync_suite_pin_claims()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  item jsonb;
  digits text;
  suite_name text;
begin
  if tg_op = 'DELETE' then
    delete from private.suite_pin_claims where nbid = old.nbid;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if new.nbid = old.nbid and new.booking_data -> 'suites' is not distinct from old.booking_data -> 'suites' then
      return new;
    end if;
    delete from private.suite_pin_claims where nbid = old.nbid;
  end if;

  for item in select value from jsonb_array_elements(coalesce(new.booking_data -> 'suites', '[]'::jsonb)) loop
    suite_name := item ->> 'name';
    digits := regexp_replace(coalesce(item ->> 'pin', ''), '[^0-9]', '', 'g');
    if coalesce(suite_name, '') = '' then
      raise exception 'Every allocated suite needs a name' using errcode = '22023';
    end if;
    if digits !~ '^[0-9]{7}$' or left(digits, 4) <> new.pin_prefix then
      -- Preserve an unchanged legacy invalid/missing PIN, which cannot sign in.
      if tg_op = 'UPDATE' and new.nbid = old.nbid and exists (
        select 1 from jsonb_array_elements(coalesce(old.booking_data -> 'suites', '[]'::jsonb)) old_suite(value)
        where old_suite.value ->> 'name' = suite_name
          and old_suite.value ->> 'pin' is not distinct from item ->> 'pin'
      ) then
        continue;
      end if;
      raise exception 'Every allocated suite needs a valid booking-prefix PIN' using errcode = '22023';
    end if;

    -- A primary key is concurrency-safe: even simultaneous staff writes
    -- cannot commit the same full PIN. The booking write rolls back on conflict.
    begin
      insert into private.suite_pin_claims (pin, nbid, suite)
      values (digits, new.nbid, suite_name);
    exception when unique_violation then
      raise exception 'A suite PIN is already assigned. Refresh bookings and retry with a different PIN.' using errcode = '23505';
    end;
  end loop;
  return new;
end;
$$;

revoke all on function private.sync_suite_pin_claims() from public, anon, authenticated;
create trigger bookings_unique_suite_pins
after insert or update or delete on public.bookings
for each row execute function private.sync_suite_pin_claims();
commit;
