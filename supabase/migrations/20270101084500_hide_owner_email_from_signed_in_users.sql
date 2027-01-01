-- Step 2 of 2. Apply only after the founder console that calls
-- admin_list_shops() is live; the previous one reads owner_email directly.
-- Anyone can register an account, so signed-in users get the same column list
-- as visitors. INSERT (shop onboarding) is a separate grant and is unchanged.
do $$
declare public_columns text;
begin
  select string_agg(quote_ident(attname), ', ' order by attnum) into public_columns
  from pg_catalog.pg_attribute
  where attrelid = 'public.shops'::regclass and attnum > 0 and not attisdropped
    and attname <> 'owner_email';
  revoke select on public.shops from authenticated;
  execute format('grant select (%s) on public.shops to authenticated', public_columns);
end $$;
