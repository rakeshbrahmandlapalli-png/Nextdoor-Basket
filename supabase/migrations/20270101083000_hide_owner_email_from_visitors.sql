-- Step 1 of 2. Safe to apply while the previous app version is still live.
-- Row level security limits rows, not columns, so a visitor allowed to read an
-- active shop could also read its owner_email. Replace the table-wide SELECT
-- with per-column grants on everything else. Columns added later are private
-- from visitors until a migration grants them explicitly.
do $$
declare public_columns text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into public_columns
  from pg_catalog.pg_attribute
  where attrelid = 'public.shops'::regclass and attnum > 0 and not attisdropped
    and attname <> 'owner_email';
  revoke select on public.shops from anon;
  execute format('grant select (%s) on public.shops to anon', public_columns);
end $$;

-- The founder console reads the address through this function, because column
-- grants cannot tell a founder from any other signed-in user.
create or replace function public.admin_list_shops()
returns table (id uuid, name text, slug text, owner_email text, active boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not private.is_platform_admin() then raise exception 'Not authorised'; end if;
  return query select s.id, s.name, s.slug, s.owner_email, s.active
    from public.shops s order by s.name;
end;
$$;
revoke all on function public.admin_list_shops() from public, anon;
grant execute on function public.admin_list_shops() to authenticated;
