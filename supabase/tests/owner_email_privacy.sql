-- Owner email privacy: run after both hide_owner_email migrations.
-- Rolled back at the end, so nothing is kept.
begin;
create temp table privacy_results (test text, result text, observed text) on commit drop;
grant insert, select on privacy_results to anon, authenticated;

insert into auth.users (id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
  ('e0000000-0000-0000-0000-000000000001','authenticated','authenticated','privacy-founder@example.invalid','','{}','{}',now(),now()),
  ('e0000000-0000-0000-0000-000000000002','authenticated','authenticated','privacy-user@example.invalid','','{}','{}',now(),now());
insert into public.platform_admins values ('e0000000-0000-0000-0000-000000000001');
insert into public.shops (slug, name, phone, owner_email, active)
  values ('privacy-shop','Privacy Shop','+919000000009','privacy-owner@example.invalid',true);

-- Runs one statement as the current role and records whether it was allowed.
create function pg_temp.expect(label text, statement text, want text) returns void language plpgsql as $$
declare got text; n bigint;
begin
  begin execute statement; get diagnostics n = row_count; got := case when n > 0 then 'rows' else 'no rows' end;
  exception when insufficient_privilege then got := 'denied'; when raise_exception then got := sqlerrm; end;
  insert into privacy_results values (label, case when got = want then 'PASS' else 'FAIL' end, got);
end $$;
grant execute on function pg_temp.expect(text,text,text) to anon, authenticated;

set local role anon;
select pg_temp.expect('Visitor cannot read owner_email', 'select owner_email from public.shops', 'denied');
select pg_temp.expect('Visitor cannot filter on owner_email', $q$select id from public.shops where owner_email like 'p%'$q$, 'denied');
select pg_temp.expect('Visitor can read storefront columns', $q$select id,slug,name,address,phone,hours,min_order,delivery_fee,delivery_radius_km,pickup_enabled,delivery_enabled,brand from public.shops where slug = 'privacy-shop' and active$q$, 'rows');
select pg_temp.expect('Visitor cannot call admin_list_shops', 'select * from public.admin_list_shops()', 'denied');

set local role authenticated;
select set_config('request.jwt.claim.sub','e0000000-0000-0000-0000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"e0000000-0000-0000-0000-000000000002","role":"authenticated"}',true);
select pg_temp.expect('Signed-in user cannot read owner_email', 'select owner_email from public.shops', 'denied');
select pg_temp.expect('Signed-in user can read the shop', $q$select id,name,phone from public.shops where slug = 'privacy-shop'$q$, 'rows');
select pg_temp.expect('Signed-in user is refused by admin_list_shops', 'select * from public.admin_list_shops()', 'Not authorised');

select set_config('request.jwt.claim.sub','e0000000-0000-0000-0000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"e0000000-0000-0000-0000-000000000001","role":"authenticated"}',true);
select pg_temp.expect('Founder sees owner_email through admin_list_shops', $q$select 1 from public.admin_list_shops() where owner_email = 'privacy-owner@example.invalid'$q$, 'rows');
select pg_temp.expect('Founder can still register a shop with an email', $q$insert into public.shops (slug,name,phone,owner_email,active) values ('privacy-new','New','+919000000008','new@example.invalid',false)$q$, 'rows');

reset role;
select pg_temp.expect('Order email service can still read owner_email',
  $q$select 1 where has_column_privilege('service_role','public.shops','owner_email','select')$q$, 'rows');
select * from privacy_results;
rollback;
