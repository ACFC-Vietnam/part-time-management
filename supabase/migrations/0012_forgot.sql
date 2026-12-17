-- "Quên mã PIN / mật khẩu" (17/12/2026): anyone on the sign-in screen can ask Admin to reset an account.
-- The answer never says whether the account exists. Admins get an inbox alert and a list in Admin ▸ Tài khoản.
-- Safe to re-run. If 0002_logic.sql is re-run, re-run 0010, 0011 and this file afterwards (pt_counts).

create table if not exists public.reset_requests (
  id           bigint generated always as identity primary key,
  profile_id   uuid references public.profiles(id) on delete cascade,   -- null = no such active account (kept only for throttling)
  login        text not null,              -- what was typed or picked: store name, Marketing group, email
  kind         text not null check (kind in ('store','dept','email')),
  note         text,
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  uuid references public.profiles(id),
  resolution   text                         -- reset | dismissed
);
create index if not exists reset_requests_open_idx on public.reset_requests (created_at) where resolved_at is null;
create index if not exists reset_requests_login_idx on public.reset_requests (lower(login), created_at desc);
alter table public.reset_requests enable row level security;
revoke all on public.reset_requests from anon, authenticated;
grant select, insert, update, delete on public.reset_requests to service_role;

-- p = {kind:'store'|'dept'|'email', store, dept, email, note}
create or replace function public.pt_forgot(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  k text := coalesce(p->>'kind', ''); who text; pr public.profiles; uname text; nt text := left(btrim(coalesce(p->>'note', '')), 200);
  last_at timestamptz; lid bigint; rid bigint;
  done jsonb := jsonb_build_object('ok', true, 'message', 'Đã gửi yêu cầu tới Admin. Admin sẽ đặt lại và gửi mã tạm cho bạn qua kênh nội bộ (Zalo / Teams / điện thoại).');
begin
  if k not in ('store','dept','email') then perform private.fail('Yêu cầu không hợp lệ.'); end if;
  who := left(btrim(case k when 'store' then p->>'store' when 'dept' then p->>'dept' else lower(p->>'email') end), 120);
  if coalesce(who, '') = '' then
    perform private.fail(case k when 'store' then 'Vui lòng chọn cửa hàng trước.' when 'dept' then 'Vui lòng chọn bộ phận trước.' else 'Vui lòng nhập email công ty.' end); end if;
  -- throttle: one request per login every 15 minutes, 30 in all every 10 minutes
  select max(created_at) into last_at from public.reset_requests where lower(login) = lower(who) and created_at > now() - interval '15 minutes';
  if last_at is not null then
    return done || jsonb_build_object('again', true, 'message', format('Bạn đã gửi yêu cầu lúc %s. Admin sẽ xử lý sớm, vui lòng không gửi lại.', to_char(last_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI')));
  end if;
  if (select count(*) from public.reset_requests where created_at > now() - interval '10 minutes') >= 30 then
    perform private.fail('Đang có quá nhiều yêu cầu. Vui lòng thử lại sau ít phút hoặc liên hệ HR.'); end if;

  if k = 'store' then
    select pf.* into pr from public.profiles pf join public.stores s on s.id = pf.store_id
     where pf.role = 'requester' and pf.requester_kind = 'store' and s.name = who and pf.active limit 1;
  elsif k = 'dept' then
    select g->>2 into uname from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>0 = who limit 1;
    select * into pr from public.profiles where username = lower(uname) and active;
  else
    select * into pr from public.profiles where username = who and active;
  end if;

  insert into public.reset_requests (profile_id, login, kind, note) values (pr.id, who, k, nullif(nt, '')) returning id into rid;
  if pr.id is not null then
    insert into public.ticket_log (ticket_id, actor_id, actor_name, action, message, detail)
    values (null, null, 'Màn hình đăng nhập', 'reset_request',
            format('%s (%s) quên %s, xin Admin đặt lại%s', pr.display_name, pr.username,
                   case when pr.role = 'requester' and pr.requester_kind <> 'audit' then 'mã PIN' else 'mật khẩu' end,
                   case when nt <> '' then ' · ghi chú: ' || nt else '' end),
            jsonb_build_object('requestId', rid, 'profileId', pr.id))
    returning id into lid;
    insert into public.inbox (user_id, log_id)
    select id, lid from public.profiles where role = 'admin' and active on conflict do nothing;
  end if;
  return done;
end $$;
revoke all on function public.pt_forgot(jsonb) from public;
grant execute on function public.pt_forgot(jsonb) to anon, authenticated;

-- Admin: open requests (only ones that matched an account)
create or replace function public.pt_admin_resets() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.require_admin();
begin
  return jsonb_build_object('ok', true, 'requests', coalesce((
    select jsonb_agg(jsonb_build_object('id', r.id, 'profileId', p.id, 'username', p.username, 'name', p.display_name, 'role', p.role, 'kind', p.requester_kind,
             'login', r.login, 'note', r.note, 'at', to_char(r.created_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM HH24:MI'),
             'times', (select count(*) from public.reset_requests x where x.profile_id = r.profile_id and x.resolved_at is null)) order by r.created_at)
      from (select distinct on (profile_id) * from public.reset_requests where resolved_at is null and profile_id is not null order by profile_id, created_at desc) r
      join public.profiles p on p.id = r.profile_id), '[]'));
end $$;

-- Admin: close every open request of one account (after resetting it, or to dismiss)
create or replace function public.pt_admin_reset_done(profile_id uuid, how text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare me public.profiles := private.require_admin(); n int;
begin
  if how not in ('reset', 'dismissed') then perform private.fail('Không rõ cách xử lý.'); end if;
  update public.reset_requests r set resolved_at = now(), resolved_by = me.id, resolution = how
   where r.profile_id = pt_admin_reset_done.profile_id and r.resolved_at is null;
  get diagnostics n = row_count;
  update public.inbox i set read_at = now()
    from public.ticket_log l
   where l.id = i.log_id and l.action = 'reset_request' and (l.detail->>'profileId')::uuid = pt_admin_reset_done.profile_id and i.read_at is null;
  return jsonb_build_object('ok', true, 'closed', n);
end $$;

-- counts (0002) + open reset requests for Admin
create or replace function public.pt_counts() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); today date := private.today();
begin
  return jsonb_build_object('ok', true,
    'unread', (select count(*) from public.inbox where user_id = me.id and read_at is null),
    'pending', case when me.role in ('hrbp','admin','manager') then (select count(*) from public.tickets where status = 'pending') else 0 end,
    'pendingUrgent', case when me.role in ('hrbp','admin','manager') then (select count(*) from public.tickets where status = 'pending' and urgent) else 0 end,
    'toAssign', case when me.role in ('ta','ta_lead','manager','admin') then (
       select count(*) from public.slots s join public.tickets t on t.id = s.ticket_id
        where s.status = 'open' and s.work_date between today and today + 14 and t.status = 'approved' and private.can_assign(t)) else 0 end,
    'resets', case when me.role = 'admin' then (select count(distinct profile_id) from public.reset_requests where resolved_at is null and profile_id is not null) else 0 end);
end $$;

revoke all on function public.pt_admin_resets(), public.pt_admin_reset_done(uuid, text), public.pt_counts() from public, anon;
grant execute on function public.pt_admin_resets(), public.pt_admin_reset_done(uuid, text), public.pt_counts() to authenticated;
revoke all on schema private from public, anon, authenticated;
