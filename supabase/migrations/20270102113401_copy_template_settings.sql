-- Separate staff configuration; no existing booking, guest or staff row changes.
create table public.copy_template_settings (
  id smallint primary key default 1 check (id = 1),
  config jsonb not null default '{"version":1,"defaultId":"standard","templates":[]}'::jsonb
    check (jsonb_typeof(config) = 'object' and config->>'version' = '1'
      and jsonb_typeof(config->'templates') = 'array'
      and jsonb_array_length(config->'templates') <= 12
      and octet_length(config::text) <= 250000),
  version integer not null default 0 check (version >= 0)
);
alter table public.copy_template_settings enable row level security;
revoke all on public.copy_template_settings from public, anon, authenticated;
grant select on public.copy_template_settings to authenticated;
grant update (config, version) on public.copy_template_settings to authenticated;
grant all on public.copy_template_settings to service_role;
create policy staff_read_copy_templates on public.copy_template_settings
  for select to authenticated using ((select public.is_staff()));
create policy admin_update_copy_templates on public.copy_template_settings
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
insert into public.copy_template_settings(id) values (1);
