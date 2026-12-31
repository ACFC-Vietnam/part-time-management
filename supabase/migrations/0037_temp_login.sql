-- 0037: temporary login set-up (Luan 31/12/2026), two switches in Admin > Cài đặt; both false = the login as before.
--   split_login:  the main address shows the store login only, e-mail accounts sign in at /hr/ (an address, not a protection).
--   store_no_pin: a store is opened without its PIN (Edge Function store-enter). Such a session can use requests, never timesheets, and can't change the PIN.
--                 Existing PINs are not touched. Switching it off ends every no-PIN session at once.
-- Needs 0036. After re-running 0013, 0022, 0033 or 0034, run this again. Safe to re-run.
insert into public.settings (key, value) values ('split_login', 'false'), ('store_no_pin', 'false') on conflict (key) do nothing;

-- signed in without a password: Supabase puts the sign-in methods of the session in the token (amr) and keeps them when it is renewed
create or replace function private.no_pin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_typeof(c -> 'amr') = 'array' and jsonb_array_length(c -> 'amr') > 0
                          and not exists (select 1 from jsonb_array_elements(c -> 'amr') m where m ->> 'method' = 'password')
                     from (select nullif(current_setting('request.jwt.claims', true), '')::jsonb c) q), false) $$;
create or replace function private.no_pin_on() returns boolean
language sql stable security definer set search_path = '' as $$ select coalesce((select value = 'true'::jsonb from public.settings where key = 'store_no_pin'), false) $$;

-- the PIN / e-mail of a store can't be changed from a no-PIN session (Supabase Auth itself would allow it): a change needs a permit
create table if not exists private.pin_permits (user_id uuid primary key, until timestamptz not null);
create or replace function private.pin_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.no_pin_on() and exists (select 1 from public.profiles p where p.id = new.id and p.requester_kind = 'store')
     and not exists (select 1 from private.pin_permits t where t.user_id = new.id and t.until > now()) then
    raise exception 'Vui lòng nhập mã PIN trước khi đổi mã.'; end if;
  return new;
end $$;
drop trigger if exists ptr_pin_guard on auth.users;
create trigger ptr_pin_guard before update on auth.users for each row
  when (old.encrypted_password is distinct from new.encrypted_password or old.email is distinct from new.email) execute function private.pin_guard();
create or replace function public.pt_pin_permit(who uuid default null) returns jsonb       -- own account after a PIN sign-in, or an Admin for anyone
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if private.no_pin() then perform private.fail('Vui lòng nhập mã PIN trước khi đổi mã.'); end if;
  if who is not null and who <> me.id then perform private.require_admin(); end if;
  insert into private.pin_permits (user_id, until) values (coalesce(who, me.id), now() + interval '2 minutes') on conflict (user_id) do update set until = excluded.until;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.pt_pin_permit(uuid) from public, anon; grant execute on function public.pt_pin_permit(uuid) to authenticated;

CREATE OR REPLACE FUNCTION private.me()
 RETURNS profiles
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare p public.profiles;
begin
  select * into p from public.profiles where id = (select auth.uid());
  if p.id is null then perform private.fail('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.'); end if;
  if not p.active then perform private.fail('Tài khoản đã bị khóa. Vui lòng liên hệ Admin.'); end if;
  if private.no_pin() and not (private.no_pin_on() and p.role = 'requester' and p.requester_kind = 'store') then
    perform private.fail('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.'); end if;
  return p;
end $function$;

CREATE OR REPLACE FUNCTION private.att_can_see(b att_batches)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles;
begin
  select * into me from public.profiles where id = (select auth.uid()) and active;
  if me.id is null then return false; end if;
  if private.no_pin() then return false; end if;      -- timesheets always need the PIN
  if me.role::text in ('admin','manager','hrbp','cb_lead') then return true; end if;
  if me.role::text = 'cb' then return b.status = 'confirmed'; end if;
  if me.role::text in ('ta_lead','ta') then return (me.role::text = 'ta_lead' and b.unit_key like 'X:%') or private.att_ta_covers(b, me.id, false); end if;
  if me.role = 'requester' then
    if b.status = 'draft' then return false; end if;
    return coalesce((me.requester_kind = 'store' and b.store_id = me.store_id), false)
        or coalesce(b.requester_id = me.id, false)
        or (me.requester_kind::text = 'project' and exists (select 1 from public.tickets t where t.event_id = b.event_id and t.requester_id = me.id));
  end if;
  return false;
end $function$;

CREATE OR REPLACE FUNCTION public.pt_session()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.me(); st public.stores;
begin
  update public.profiles set last_login_at = now() where id = me.id;
  select * into st from public.stores where id = me.store_id;
  return jsonb_build_object('ok', true, 'session', jsonb_build_object(
    'id', me.id, 'role', case when me.role = 'requester' then case me.requester_kind::text when 'store' then 'store' when 'audit' then 'audit' when 'project' then 'project' else 'dept' end else me.role::text end,
    'userRole', me.role, 'kind', me.requester_kind, 'name', me.display_name, 'account', me.username,
    'lead', me.role in ('ta_lead','manager','admin'), 'region', me.region, 'code', me.dept_code,
    'brand', st.brand_code, 'city', st.city, 'store', st.name, 'storeId', st.id,
    'group', (private.mkt_group(me)->>0),
    'brands', coalesce(case when jsonb_typeof(private.mkt_group(me)->3) = 'array' then private.mkt_group(me)->3 end, '[]'::jsonb),
    'mustChange', me.must_change_pw and not private.no_pin(), 'noPin', private.no_pin()));
end $function$;

CREATE OR REPLACE FUNCTION public.pt_counts()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.me(); today date := private.today();
begin
  return jsonb_build_object('ok', true,
    'unread', (select count(*) from public.inbox where user_id = me.id and read_at is null),
    'pending', case when me.role in ('hrbp','admin','manager') then (select count(*) from public.tickets where status = 'pending') else 0 end,
    'pendingUrgent', case when me.role in ('hrbp','admin','manager') then (select count(*) from public.tickets where status = 'pending' and urgent) else 0 end,
    'toAssign', case when me.role in ('ta','ta_lead','manager','admin') then (
       select count(*) from public.slots s join public.tickets t on t.id = s.ticket_id
        where s.status = 'open' and s.work_date between today and today + 14 and t.status = 'approved' and private.can_assign(t)) else 0 end,
    'resets', case when me.role = 'admin' then (select count(distinct profile_id) from public.reset_requests where resolved_at is null and profile_id is not null) else 0 end,
    -- requester: every timesheet waiting for them; it stays here until they send it, not until they open it
    'attTodo', case when me.role = 'requester' then coalesce((
       select jsonb_agg(jsonb_build_object('id', b.id, 'label', b.label, 'period', private.att_period_label(b.month, b.half), 'dueAt', b.due_at, 'late', b.due_at < now(),
                'back', b.back_at is not null, 'reason', b.back_reason) order by b.due_at, b.label)
         from public.att_batches b where b.status = 'with_store' and private.att_can_see(b) and private.att_open_for_store(b)), '[]') else '[]'::jsonb end,
    'attLocked', case when private.no_pin() then (select count(*) from public.att_batches b where b.store_id = me.store_id and private.att_open_for_store(b)) else 0 end,
    'attDraft', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status = 'draft' and private.att_can_edit(b)) else 0 end,
    'attTa', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status in ('store_done','returned') and private.att_can_edit(b)) else 0 end,
    'attLate', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status = 'with_store' and private.att_overdue(b) and private.att_can_edit(b)) else 0 end,
    'attHr', case when me.role in ('hrbp','manager','admin') then (select count(*) from public.att_batches where status = 'submitted') else 0 end);
end $function$;

CREATE OR REPLACE FUNCTION public.pt_public_meta()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('ok', true,
    'stores', coalesce((select jsonb_agg(jsonb_build_array(s.brand_code, s.city, s.name, s.login) order by s.name)
                          from public.stores s where s.login is not null and s.status not ilike 'closed%'), '[]'),
    'brandNames', coalesce((select jsonb_object_agg(brand_code, brand_name) from (select distinct on (brand_code) brand_code, coalesce(brand_name, brand_code) brand_name from public.stores order by brand_code) b), '{}'),
    'depts', coalesce(private.setting('depts'), '[["Marketing","MKT","dept-mkt"]]'::jsonb),
    'splitLogin', coalesce(private.setting('split_login') = 'true'::jsonb, false), 'storeNoPin', private.no_pin_on(),
    'hrContact', coalesce(private.setting('hr_contact') #>> '{}', 'HR Communication · hrcommunication@acfc.com.vn'))
$function$;
