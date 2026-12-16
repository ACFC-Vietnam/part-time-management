-- ACFC Part-time Request 2.0 — rules and RPCs
-- Every RPC is SECURITY DEFINER with an empty search_path and checks the caller itself.
-- Errors are raised as plain Vietnamese messages (errcode P0001) that the site shows as-is.

-- ================================================================ helpers (private schema is not exposed by the API)
create or replace function private.today() returns date
language sql stable set search_path = '' as $$ select (now() at time zone 'Asia/Ho_Chi_Minh')::date $$;

create or replace function private.setting(k text, fallback jsonb default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((select value from public.settings where key = k), fallback) $$;

create or replace function private.fail(msg text) returns void
language plpgsql set search_path = '' as $$ begin raise exception using message = msg, errcode = 'P0001'; end $$;

create or replace function private.me() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare p public.profiles;
begin
  select * into p from public.profiles where id = (select auth.uid());
  if p.id is null then perform private.fail('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.'); end if;
  if not p.active then perform private.fail('Tài khoản đã bị khóa. Vui lòng liên hệ Admin.'); end if;
  return p;
end $$;

create or replace function private.is_role(variadic roles public.user_role[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and active and role = any(roles)) $$;

-- Does responsibility row r cover ticket t?
create or replace function private.covers(r public.responsibilities, t public.tickets) returns boolean
language sql immutable set search_path = '' as $$
  select r.ticket_type = t.type and (r.brand_code = '*' or r.brand_code = t.brand_code) and (r.region = '*' or r.region = t.region) $$;

-- TAs whose rows the caller may ASSIGN for: self (TA), team + self (TA Lead).
create or replace function private.assign_scope(uid uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select p.id from public.profiles p, public.profiles me
   where me.id = uid and p.active
     and ((me.role = 'ta' and p.id = me.id)
       or (me.role = 'ta_lead' and (p.id = me.id or p.lead_id = me.id))) $$;

-- TAs whose rows the caller may SEE: team-mates under the same lead (TA), team (TA Lead).
create or replace function private.view_scope(uid uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select p.id from public.profiles p, public.profiles me
   where me.id = uid and p.active
     and ((me.role = 'ta' and (p.id = me.id or (me.lead_id is not null and (p.lead_id = me.lead_id or p.id = me.lead_id))))
       or (me.role = 'ta_lead' and (p.id = me.id or p.lead_id = me.id))) $$;

create or replace function private.can_see(t public.tickets) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = (select auth.uid()) and active;
  if me.id is null then return false; end if;
  if me.role in ('admin','manager','hrbp') then return true; end if;
  if me.role = 'requester' then return t.requester_id = me.id; end if;
  return exists (select 1 from public.responsibilities r
                  where r.ta_id in (select private.view_scope(me.id)) and private.covers(r, t));
end $$;

create or replace function private.can_assign(t public.tickets) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = (select auth.uid()) and active;
  if me.id is null then return false; end if;
  if me.role in ('admin','manager') then return true; end if;
  if me.role not in ('ta','ta_lead') then return false; end if;
  return exists (select 1 from public.responsibilities r
                  where r.ta_id in (select private.assign_scope(me.id)) and private.covers(r, t));
end $$;

-- Responsible TAs for a ticket, plus their leads (for the inbox).
create or replace function private.ticket_tas(tid bigint) returns uuid[]
language sql stable security definer set search_path = '' as $$
  with t as (select * from public.tickets where id = tid),
  tas as (select distinct r.ta_id from public.responsibilities r, t where private.covers(r, t::public.tickets))
  select coalesce(array_agg(distinct x), '{}') from (
    select ta_id as x from tas
    union select p.lead_id from public.profiles p join tas on p.id = tas.ta_id where p.lead_id is not null) s $$;

create or replace function private.owner_names(t public.tickets) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(string_agg(distinct p.display_name, ', '), '')
    from public.responsibilities r join public.profiles p on p.id = r.ta_id and p.active
   where private.covers(r, t) $$;

create or replace function private.users_with(roles public.user_role[]) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(id), '{}') from public.profiles where active and role = any(roles) $$;

-- Write a log line and fan it out to the inbox of each target (never the actor).
create or replace function private.log(tid bigint, act text, msg text, det jsonb, targets uuid[]) returns bigint
language plpgsql security definer set search_path = '' as $$
declare lid bigint; me public.profiles;
begin
  select * into me from public.profiles where id = (select auth.uid());
  insert into public.ticket_log (ticket_id, actor_id, actor_name, action, message, detail)
  values (tid, me.id, coalesce(me.display_name, 'Hệ thống'), act, msg, coalesce(det, '{}'::jsonb)) returning id into lid;
  insert into public.inbox (user_id, log_id)
  select distinct u, lid from unnest(coalesce(targets, '{}')) u
   where u is not null and u is distinct from me.id and exists (select 1 from public.profiles p where p.id = u and p.active)
  on conflict do nothing;
  return lid;
end $$;

create or replace function private.hhmm(t time) returns text
language sql immutable set search_path = '' as $$ select to_char(t, 'HH24:MI') $$;

create or replace function private.dm(d date) returns text
language sql immutable set search_path = '' as $$ select to_char(d, 'DD/MM') $$;

create or replace function private.store_label(t public.tickets) returns text
language sql stable security definer set search_path = '' as $$
  select case when t.store_id is not null then (select name from public.stores where id = t.store_id)
              else 'AUDIT POOL ' || t.city end $$;

-- Shift interval on a given date (overnight shifts end the next day).
create or replace function private.shift_range(d date, s time, e time) returns tsrange
language sql immutable set search_path = '' as $$
  select tsrange(d + s, case when e <= s then d + 1 + e else d + e end, '[)') $$;

-- ================================================================ ticket creation (shared by request + HRBP backdate)
create or replace function private.create_ticket(req public.profiles, p jsonb, mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  today date := private.today();
  horizon int := coalesce((private.setting('horizon_days','180'))::int, 180);
  urgent_n int := coalesce((private.setting('urgent_days','2'))::int, 2);
  max_hc int := coalesce((private.setting('max_headcount','10'))::int, 10);
  max_aud int := coalesce((private.setting('max_audit_stores','30'))::int, 30);
  ttype public.ticket_type; st public.stores; ev public.events; t public.tickets;
  s_start time; s_end time; rsn public.reasons; d text; hc int; dd date;
  pool bigint[]; regions text[]; cities text[]; urgent_days date[] := '{}'; n_days int := 0; n_slots int := 0;
  pos text; positions jsonb := private.setting('positions', '{}'::jsonb); grp_brands jsonb;
begin
  -- type
  ttype := case when coalesce(p->>'type','') = 'sale_project' then 'sale_project'::public.ticket_type
                when req.requester_kind = 'audit' then 'audit'
                when req.requester_kind = 'marketing' then 'marketing'
                else 'store' end;
  if ttype = 'sale_project' and req.requester_kind = 'audit' then perform private.fail('Tài khoản Audit không tạo được yêu cầu Sale Project.'); end if;

  -- shift
  begin s_start := (p->>'start')::time; s_end := (p->>'end')::time;
  exception when others then perform private.fail('Giờ ca không hợp lệ.'); end;
  if s_start is null or s_end is null then perform private.fail('Vui lòng chọn giờ ca.'); end if;
  if s_start = s_end then perform private.fail('Giờ bắt đầu và kết thúc không được trùng nhau.'); end if;

  -- event
  if ttype = 'sale_project' then
    select * into ev from public.events where id = nullif(p->>'eventId','')::bigint;
    if ev.id is null or (not ev.enabled and mode = 'request') then perform private.fail('Sự kiện Sale Project chưa mở hoặc không tồn tại.'); end if;
  end if;

  -- reason
  select * into rsn from public.reasons r where r.active and r.label = p->>'reason' and (r.scope = 'all' or r.scope = ttype::text) limit 1;
  if rsn.id is null then perform private.fail('Vui lòng chọn lý do yêu cầu.'); end if;
  if rsn.note_required and coalesce(btrim(p->>'note'),'') = '' then perform private.fail(format('Lý do “%s” cần ghi chú thêm.', rsn.label)); end if;

  -- store(s)
  if ttype = 'audit' then
    select array_agg(distinct s.id), array_agg(distinct s.region), array_agg(distinct s.city)
      into pool, regions, cities
      from public.stores s where s.name in (select jsonb_array_elements_text(coalesce(p->'stores','[]'::jsonb)));
    if pool is null then perform private.fail('Vui lòng chọn ít nhất 1 cửa hàng cần kiểm kê.'); end if;
    if array_length(pool,1) > max_aud then perform private.fail(format('Tối đa %s cửa hàng cho một yêu cầu kiểm kê.', max_aud)); end if;
    if array_length(regions,1) > 1 then perform private.fail('Danh sách cửa hàng có cả miền Bắc và miền Nam. Vui lòng tách thành 2 yêu cầu, mỗi miền một yêu cầu.'); end if;
  elsif req.requester_kind = 'store' then
    select * into st from public.stores where id = req.store_id;
  else
    select * into st from public.stores where name = p->>'store';
    if st.id is null then perform private.fail('Vui lòng chọn 1 cửa hàng.'); end if;
  end if;
  if st.id is not null and st.status ilike 'closed%' then perform private.fail('Cửa hàng này đã đóng cửa.'); end if;
  if req.requester_kind = 'marketing' and st.id is not null then
    select g->3 into grp_brands from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = req.username limit 1;
    if jsonb_typeof(grp_brands) = 'array' and jsonb_array_length(grp_brands) > 0 and not (grp_brands ? st.brand_code) then
      perform private.fail('Cửa hàng ' || st.name || ' không thuộc nhóm brand của bạn.'); end if;
  end if;

  -- days
  if jsonb_typeof(p->'days') is distinct from 'object' then perform private.fail('Vui lòng chọn ít nhất 1 ngày.'); end if;
  for d, hc in select key, (value)::int from jsonb_each_text(p->'days') loop
    if hc is null or hc <= 0 then continue; end if;
    begin dd := d::date; exception when others then perform private.fail('Ngày không hợp lệ: ' || d); end;
    if hc > max_hc then perform private.fail(format('Tối đa %s người mỗi ngày.', max_hc)); end if;
    if mode = 'request' and dd <= today then perform private.fail('Yêu cầu phải bắt đầu từ ngày mai trở đi (cần HRBP duyệt trước). Ngày cũ hơn vui lòng gửi email cho HRBP.'); end if;
    if dd > today + horizon then perform private.fail(format('Chỉ đặt trước tối đa %s ngày.', horizon)); end if;
    if mode = 'backdate' and dd < today - 60 then perform private.fail('Chỉ nhập bù tối đa 60 ngày trước.'); end if;
    if ttype = 'sale_project' and (dd < ev.starts_on or dd > ev.ends_on) then
      perform private.fail(format('Ngày %s nằm ngoài thời gian sự kiện %s (%s–%s).', private.dm(dd), ev.name, private.dm(ev.starts_on), private.dm(ev.ends_on))); end if;
    if mode = 'request' and dd <= today + urgent_n then urgent_days := urgent_days || dd; end if;
    n_days := n_days + 1; n_slots := n_slots + hc;
  end loop;
  if n_days = 0 then perform private.fail('Vui lòng chọn ít nhất 1 ngày.'); end if;
  if coalesce(array_length(urgent_days,1),0) > 0 and coalesce(btrim(p->>'urgentReason'),'') = '' then
    perform private.fail('Có ngày gấp (trong vòng ' || urgent_n || ' ngày tới). Vui lòng ghi lý do gấp.'); end if;
  if mode = 'backdate' and coalesce(btrim(p->>'backdateRef'),'') = '' then perform private.fail('Vui lòng nhập mã/tiêu đề email tham chiếu cho yêu cầu bù.'); end if;

  pos := case when ttype = 'sale_project' then ev.position else coalesce(positions->>ttype::text, 'Part-time Staff') end;

  insert into public.tickets (type, event_id, requester_id, created_by, requester_label, region, city, store_id, brand_code, position,
                              shift_start, shift_end, reason, note, urgent, urgent_reason, backdate, backdate_ref, status, decided_by, decided_at)
  values (ttype, ev.id, req.id, (select auth.uid()),
          case req.requester_kind when 'store' then 'Cửa hàng ' || st.name when 'audit' then 'Audit: ' || req.display_name else 'Bộ phận: ' || req.display_name end,
          case when ttype = 'audit' then regions[1] else st.region end,
          case when ttype = 'audit' then (case when array_length(cities,1) = 1 then cities[1] else 'miền ' || case regions[1] when 'North' then 'Bắc' else 'Nam' end end) else st.city end,
          case when ttype = 'audit' then null else st.id end,
          case when ttype = 'audit' then 'AUD' else st.brand_code end,
          pos, s_start, s_end, rsn.label, coalesce(btrim(p->>'note'),''),
          coalesce(array_length(urgent_days,1),0) > 0, nullif(btrim(p->>'urgentReason'),''),
          mode = 'backdate', nullif(btrim(p->>'backdateRef'),''),
          case when mode = 'backdate' then 'approved'::public.ticket_status else 'pending' end,
          case when mode = 'backdate' then (select auth.uid()) end,
          case when mode = 'backdate' then now() end)
  returning * into t;

  update public.tickets set code = 'PT' || to_char(today,'YYMM') || '-' || lpad(t.id::text, 5, '0') where id = t.id returning * into t;

  insert into public.ticket_days (ticket_id, work_date, requested, headcount, urgent)
  select t.id, key::date, value::int, value::int, key::date = any(urgent_days)
    from jsonb_each_text(p->'days') where value::int > 0;

  if ttype = 'audit' then insert into public.ticket_stores select t.id, unnest(pool); end if;

  if mode = 'backdate' then
    perform private.make_slots(t.id, true);
    perform private.log(t.id, 'backdated', format('HRBP nhập bù %s (%s) · email: %s', t.code, private.store_label(t), t.backdate_ref),
                        jsonb_build_object('days', n_days, 'slots', n_slots), private.ticket_tas(t.id) || req.id);
  else
    perform private.log(t.id, 'submitted',
      format('%s gửi yêu cầu %s · %s · %s người/ngày · %s ngày%s', t.requester_label, t.code, private.store_label(t),
             (select max(requested) from public.ticket_days where ticket_id = t.id), n_days, case when t.urgent then ' · GẤP' else '' end),
      jsonb_build_object('days', n_days, 'slots', n_slots, 'urgent', t.urgent), private.users_with(array['hrbp']::public.user_role[]));
  end if;

  return jsonb_build_object('ok', true, 'id', t.id, 'code', t.code, 'codes', jsonb_build_array(t.code), 'row', t.id,
    'days', n_days, 'slots', n_slots, 'urgentDays', to_jsonb(urgent_days), 'status', t.status, 'stores',
    case when ttype = 'audit' then (select jsonb_agg(name) from public.stores where id = any(pool)) else jsonb_build_array(st.name) end);
end $$;

-- Create one slot per person-day. Past days are marked expired unless include_past (HRBP backdate).
create or replace function private.make_slots(tid bigint, include_past boolean) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not include_past then
    update public.ticket_days set expired = true where ticket_id = tid and work_date < private.today() and not expired;
  end if;
  insert into public.slots (ticket_id, work_date, seq)
  select d.ticket_id, d.work_date, g from public.ticket_days d, generate_series(1, d.headcount) g
   where d.ticket_id = tid and not d.expired and d.headcount > 0
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ================================================================ public RPCs
-- Before login: stores for the picker + department accounts.
create or replace function public.pt_public_meta() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('ok', true,
    'stores', coalesce((select jsonb_agg(jsonb_build_array(s.brand_code, s.city, s.name, s.login) order by s.name)
                          from public.stores s where s.login is not null and s.status not ilike 'closed%'), '[]'),
    'brandNames', coalesce((select jsonb_object_agg(brand_code, brand_name) from (select distinct on (brand_code) brand_code, coalesce(brand_name, brand_code) brand_name from public.stores order by brand_code) b), '{}'),
    'depts', coalesce(private.setting('depts'), '[["Marketing","MKT","dept-mkt"]]'::jsonb),
    'hrContact', coalesce(private.setting('hr_contact') #>> '{}', 'HR Communication · hrcommunication@acfc.com.vn'))
$$;

create or replace function public.pt_session() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); st public.stores;
begin
  update public.profiles set last_login_at = now() where id = me.id;
  select * into st from public.stores where id = me.store_id;
  return jsonb_build_object('ok', true, 'session', jsonb_build_object(
    'id', me.id, 'role', case when me.role = 'requester' then case me.requester_kind when 'store' then 'store' when 'audit' then 'audit' else 'dept' end else me.role::text end,
    'userRole', me.role, 'kind', me.requester_kind, 'name', me.display_name, 'account', me.username,
    'lead', me.role in ('ta_lead','manager','admin'), 'region', me.region, 'code', me.dept_code,
    'brand', st.brand_code, 'city', st.city, 'store', st.name, 'storeId', st.id,
    'group', (select g->>0 from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = me.username limit 1),
    'brands', coalesce((select g->3 from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = me.username and jsonb_typeof(g->3) = 'array' limit 1), '[]'::jsonb),
    'mustChange', me.must_change_pw));
end $$;

create or replace function public.pt_password_changed() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin update public.profiles set must_change_pw = false where id = me.id; return jsonb_build_object('ok', true); end $$;

create or replace function public.pt_meta() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); today date := private.today();
begin
  return jsonb_build_object('ok', true, 'today', today, 'firstDate', today + 1,
    'lastDate', today + coalesce((private.setting('horizon_days','180'))::int, 180),
    'urgentDays', coalesce((private.setting('urgent_days','2'))::int, 2),
    'maxHc', coalesce((private.setting('max_headcount','10'))::int, 10),
    'maxAuditStores', coalesce((private.setting('max_audit_stores','30'))::int, 30),
    'auditBrand', 'AUD',
    'quickShifts', coalesce(private.setting('quick_shifts'), '[]'),
    'brandNames', coalesce((select jsonb_object_agg(brand_code, brand_name) from (select distinct on (brand_code) brand_code, coalesce(brand_name, brand_code) brand_name from public.stores order by brand_code) b), '{}'),
    'stores', coalesce((select jsonb_agg(jsonb_build_array(brand_code, city, name, region, mall_code) order by name) from public.stores where status not ilike 'closed%'), '[]'),
    'reasons', coalesce((select jsonb_agg(jsonb_build_object('reason', label, 'scope', scope, 'noteRequired', note_required) order by sort, id) from public.reasons where active), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'from', starts_on, 'to', ends_on, 'position', position) order by starts_on)
                          from public.events where enabled and ends_on >= today), '[]'),
    'positions', coalesce(private.setting('positions'), '{}'),
    'depts', coalesce(private.setting('depts'), '[]'),
    'role', me.role, 'kind', me.requester_kind);
end $$;

create or replace function public.pt_submit(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role <> 'requester' then perform private.fail('Chỉ tài khoản yêu cầu (Cửa hàng / Audit / Bộ phận) mới tạo yêu cầu.'); end if;
  return private.create_ticket(me, p, 'request');
end $$;

-- HRBP enters a backdated (or same-day) ticket on behalf of a requester, with an email reference. Goes straight to TA.
create or replace function public.pt_hr_backdate(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); req public.profiles;
begin
  if me.role not in ('hrbp','admin') then perform private.fail('Chỉ HRBP mới nhập bù yêu cầu.'); end if;
  select * into req from public.profiles where role = 'requester' and active
     and (username = lower(p->>'requester') or (requester_kind = 'store' and store_id = (select id from public.stores where name = p->>'store')))
   order by (username = lower(p->>'requester')) desc limit 1;
  if req.id is null then perform private.fail('Không tìm thấy tài khoản yêu cầu.'); end if;
  return private.create_ticket(req, p, 'backdate');
end $$;

create or replace function public.pt_decide(ticket_id bigint, accept boolean, note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare me public.profiles := private.me(); t public.tickets; n int;
begin
  if me.role not in ('hrbp','manager','admin') then perform private.fail('Chỉ HRBP / Manager mới duyệt / từ chối yêu cầu.'); end if;
  select * into t from public.tickets where id = ticket_id for update;
  if t.id is null then perform private.fail('Không tìm thấy yêu cầu.'); end if;
  if t.status <> 'pending' then perform private.fail('Yêu cầu này đã được xử lý (' || t.status || ').'); end if;
  if not accept then
    if coalesce(btrim(note),'') = '' then perform private.fail('Vui lòng nhập lý do từ chối.'); end if;
    update public.tickets set status = 'rejected', decided_by = me.id, decided_at = now(), decision_note = btrim(note), updated_at = now() where id = t.id;
    perform private.log(t.id, 'rejected', format('%s %s từ chối %s · %s', case me.role when 'manager' then 'Manager' when 'admin' then 'Admin' else 'HRBP' end, me.display_name, t.code, btrim(note)), '{}', array[t.requester_id]);
    return jsonb_build_object('ok', true, 'status', 'rejected');
  end if;
  n := private.make_slots(t.id, false);
  if n = 0 then
    update public.tickets set status = 'expired', decided_by = me.id, decided_at = now(), updated_at = now() where id = t.id;
    perform private.log(t.id, 'expired', format('%s hết hạn: tất cả các ngày đã qua khi duyệt.', t.code), '{}', array[t.requester_id]);
    return jsonb_build_object('ok', false, 'error', 'Tất cả các ngày của yêu cầu này đã qua, yêu cầu được chuyển sang Hết hạn.');
  end if;
  update public.tickets set status = 'approved', decided_by = me.id, decided_at = now(), decision_note = nullif(btrim(note),''), updated_at = now() where id = t.id;
  perform private.log(t.id, 'approved', format('%s %s duyệt %s · %s · %s slot chờ xếp', case me.role when 'manager' then 'Manager' when 'admin' then 'Admin' else 'HRBP' end, me.display_name, t.code, private.store_label(t), n),
                      jsonb_build_object('slots', n), private.ticket_tas(t.id) || t.requester_id);
  return jsonb_build_object('ok', true, 'status', 'approved', 'slots', n);
end $$;

-- Reduce or cancel days. Increase = new ticket. Requesters can't go below the filled count; HR roles release people.
create or replace function public.pt_change(ticket_id bigint, days jsonb, reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  me public.profiles := private.me(); t public.tickets; today date := private.today();
  hr boolean; d text; nv int; cur public.ticket_days; filled int; conflicts text[] := '{}';
  cancelled int := 0; released int := 0; need int; s record; changed text[] := '{}'; left_days int;
begin
  select * into t from public.tickets where id = ticket_id for update;
  if t.id is null or not private.can_see(t) then perform private.fail('Không tìm thấy yêu cầu này.'); end if;
  hr := me.role in ('hrbp','admin','manager');
  if not hr and t.requester_id is distinct from me.id then perform private.fail('Bạn không có quyền sửa yêu cầu này.'); end if;
  if t.status not in ('pending','approved') then perform private.fail('Yêu cầu đã ' || t.status || ', không thể sửa.'); end if;
  if coalesce(btrim(reason),'') = '' then perform private.fail('Vui lòng nhập lý do giảm / hủy.'); end if;

  -- validate everything first
  for d, nv in select key, value::int from jsonb_each_text(days) loop
    select * into cur from public.ticket_days where ticket_days.ticket_id = t.id and work_date = d::date;
    if cur.ticket_id is null then perform private.fail('Ngày ' || d || ' không có trong yêu cầu.'); end if;
    if d::date < today then perform private.fail('Không sửa được ngày đã qua (' || private.dm(d::date) || ').'); end if;
    if nv < 0 then perform private.fail('Số người không hợp lệ.'); end if;
    if nv > cur.headcount then perform private.fail('Muốn tăng số người, vui lòng tạo yêu cầu mới (cần HRBP duyệt).'); end if;
    if not hr and t.status = 'approved' then
      select count(*) into filled from public.slots where slots.ticket_id = t.id and work_date = cur.work_date and status = 'filled';
      if nv < filled then conflicts := conflicts || d; end if;
    end if;
  end loop;
  if array_length(conflicts,1) > 0 then
    return jsonb_build_object('ok', false, 'filledConflict', to_jsonb(conflicts),
      'error', 'Không thể giảm/hủy các ngày đã có người được xếp: ' ||
               (select string_agg(private.dm(x::date), ', ') from unnest(conflicts) x) || '. Vui lòng liên hệ TA phụ trách hoặc HRBP.');
  end if;

  for d, nv in select key, value::int from jsonb_each_text(days) loop
    select * into cur from public.ticket_days where ticket_days.ticket_id = t.id and work_date = d::date for update;
    if nv = cur.headcount then continue; end if;
    changed := changed || (private.dm(d::date) || ': ' || cur.headcount || '→' || nv);
    if t.status = 'approved' then
      need := cur.headcount - nv;
      -- open slots first (highest seq), then filled ones (HR only — already validated for requesters)
      for s in select sl.id, sl.status from public.slots sl
                where sl.ticket_id = t.id and sl.work_date = cur.work_date and sl.status <> 'cancelled'
                order by (sl.status = 'filled'), sl.seq desc limit need loop
        if s.status = 'filled' then
          update public.assignments set released_at = now(), released_by = me.id, release_reason = 'Giảm/hủy: ' || btrim(reason)
           where slot_id = s.id and released_at is null;
          released := released + 1;
        end if;
        update public.slots set status = 'cancelled', cancelled_by = me.id, cancelled_at = now(), cancel_reason = btrim(reason) where id = s.id;
        cancelled := cancelled + 1;
      end loop;
    else
      cancelled := cancelled + (cur.headcount - nv);
    end if;
    update public.ticket_days set headcount = nv where ticket_days.ticket_id = t.id and work_date = cur.work_date;
  end loop;

  if array_length(changed,1) is null then return jsonb_build_object('ok', true, 'stats', jsonb_build_object('cancelled', 0)); end if;

  select count(*) into left_days from public.ticket_days where ticket_days.ticket_id = t.id and headcount > 0 and (work_date >= today or t.status = 'approved') and not expired;
  if left_days = 0 then
    update public.tickets set status = 'cancelled', cancel_reason = btrim(reason), updated_at = now() where id = t.id;
  else
    update public.tickets set updated_at = now() where id = t.id;
  end if;

  perform private.log(t.id, case when left_days = 0 then 'cancelled' else 'reduced' end,
    format('%s %s %s · %s · lý do: %s%s', me.display_name, case when left_days = 0 then 'hủy' else 'giảm' end, t.code,
           array_to_string(changed, ', '), btrim(reason), case when released > 0 then format(' · bỏ xếp %s người', released) else '' end),
    jsonb_build_object('changes', to_jsonb(changed), 'released', released),
    private.users_with(array['hrbp']::public.user_role[]) || case when t.status = 'approved' then private.ticket_tas(t.id) else '{}'::uuid[] end || t.requester_id);

  return jsonb_build_object('ok', true, 'row', t.id, 'code', t.code, 'cancelledAll', left_days = 0,
    'stats', jsonb_build_object('cancelled', cancelled, 'released', released, 'added', 0));
end $$;

create or replace function public.pt_cancel(ticket_id bigint, reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare dj jsonb;
begin
  select coalesce(jsonb_object_agg(work_date::text, 0), '{}') into dj
    from public.ticket_days where ticket_days.ticket_id = pt_cancel.ticket_id and work_date >= private.today() and headcount > 0;
  if dj = '{}'::jsonb then perform private.fail('Không còn ngày nào sắp tới để hủy.'); end if;
  return public.pt_change(ticket_id, dj, reason);
end $$;

-- Ticket list in the shape the site already renders (+ workflow fields).
create or replace function private.ticket_json(t public.tickets, today date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'row', t.id, 'id', t.id, 'code', t.code, 'type', t.type, 'state', t.status, 'valid', 'OK',
    'brand', t.brand_code, 'city', t.city, 'region', t.region, 'store', private.store_label(t),
    'stores', case when t.type = 'audit' then (select coalesce(jsonb_agg(s.name order by s.name), '[]') from public.ticket_stores ts join public.stores s on s.id = ts.store_id where ts.ticket_id = t.id) else '[]'::jsonb end,
    'start', private.hhmm(t.shift_start), 'end', private.hhmm(t.shift_end), 'position', t.position,
    'event', (select name from public.events where id = t.event_id),
    'reason', t.reason, 'note', t.note, 'by', t.requester_label, 'urgent', t.urgent, 'urgentReason', t.urgent_reason,
    'backdate', t.backdate, 'backdateRef', t.backdate_ref,
    'decisionNote', t.decision_note, 'cancelReason', t.cancel_reason,
    'decidedBy', (select display_name from public.profiles where id = t.decided_by),
    'firstRequest', to_char(t.created_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'),
    'lastUpdate', to_char(t.updated_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'),
    'days', coalesce((select jsonb_object_agg(work_date::text, headcount) from public.ticket_days where ticket_id = t.id and headcount > 0), '{}'),
    'requested', coalesce((select jsonb_object_agg(work_date::text, requested) from public.ticket_days where ticket_id = t.id), '{}'),
    'urgentDays', coalesce((select jsonb_agg(work_date order by work_date) from public.ticket_days where ticket_id = t.id and urgent), '[]'),
    'upcoming', (select count(*) from public.ticket_days where ticket_id = t.id and headcount > 0 and work_date >= today and t.status in ('pending','approved')),
    'mine', private.can_assign(t), 'owner', private.owner_names(t)) $$;

create or replace function private.status_json(tids bigint[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, v), '{}') from (
    select t.code || '|' || s.work_date as k,
           jsonb_build_object('total', count(*) filter (where s.status <> 'cancelled'),
                              'filled', count(*) filter (where s.status = 'filled'),
                              'open', count(*) filter (where s.status = 'open'),
                              'cancel', count(*) filter (where s.status = 'cancelled'),
                              'names', coalesce(jsonb_agg(p.full_name order by s.seq) filter (where s.status = 'filled' and p.full_name is not null), '[]')) as v
      from public.slots s join public.tickets t on t.id = s.ticket_id
      left join public.assignments a on a.slot_id = s.id and a.released_at is null
      left join public.people p on p.msnv = a.msnv
     where s.ticket_id = any(tids)
     group by t.code, s.work_date) x $$;

create or replace function public.pt_list(scope text default 'mine', since date default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); today date := private.today(); ids bigint[];
begin
  if scope = 'mine' or me.role = 'requester' then
    select array_agg(id order by id desc) into ids from public.tickets where requester_id = me.id;
  else
    if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
    select array_agg(t.id order by t.id desc) into ids from public.tickets t
     where private.can_see(t)
       and (scope = 'all' or (scope = 'pending' and t.status = 'pending'))
       and (since is null or exists (select 1 from public.ticket_days d where d.ticket_id = t.id and d.work_date >= since));
  end if;
  return jsonb_build_object('ok', true, 'today', today, 'pending', '[]'::jsonb,
    'requests', coalesce((select jsonb_agg(private.ticket_json(t, today) order by t.urgent and t.status = 'pending' desc, t.id desc) from public.tickets t where t.id = any(ids)), '[]'),
    'status', private.status_json(ids));
end $$;

create or replace function public.pt_ticket_log(ticket_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_variable
declare t public.tickets;
begin
  perform private.me();
  select * into t from public.tickets where id = ticket_id;
  if t.id is null or not private.can_see(t) then perform private.fail('Không tìm thấy yêu cầu này.'); end if;
  return jsonb_build_object('ok', true, 'log', coalesce((select jsonb_agg(jsonb_build_object('at', to_char(created_at at time zone 'Asia/Ho_Chi_Minh','DD/MM HH24:MI'), 'by', actor_name, 'action', action, 'message', message) order by created_at desc)
    from public.ticket_log l where l.ticket_id = t.id), '[]'));
end $$;

-- ================================================================ TA
create or replace function public.pt_ta_shifts() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); today date := private.today(); from_d date := private.today() - 30;
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true, 'today', today, 'from', from_d,
    'shifts', coalesce((
      select jsonb_agg(x order by (x->>'urgent')::boolean desc, x->>'store', x->>'start') from (
        select private.ticket_json(t, today) || jsonb_build_object(
          'dates', (select coalesce(jsonb_object_agg(dd, v), '{}') from (
             select s.work_date::text dd, jsonb_build_object(
               'total', count(*) filter (where s.status <> 'cancelled'),
               'filled', count(*) filter (where s.status = 'filled'),
               'open', count(*) filter (where s.status = 'open'),
               'urgent', bool_or(d.urgent),
               'people', coalesce(jsonb_agg(jsonb_build_object('name', p.full_name, 'msnv', a.msnv, 'pic', a.assigned_by_name) order by s.seq)
                                  filter (where a.id is not null), '[]')) v
               from public.slots s
               join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
               left join public.assignments a on a.slot_id = s.id and a.released_at is null
               left join public.people p on p.msnv = a.msnv
              where s.ticket_id = t.id and s.work_date >= from_d
              group by s.work_date) q)) x
        from public.tickets t
       where t.status = 'approved' and private.can_see(t)
         and exists (select 1 from public.slots s where s.ticket_id = t.id and s.work_date >= from_d)) y), '[]'));
end $$;

create or replace function public.pt_ta_candidates() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true, 'candidates', coalesce((
    select jsonb_agg(jsonb_build_object('msnv', msnv, 'name', full_name, 'phone', phone, 'cccd4', cccd_last4, 'area', city, 'region', region) order by full_name)
      from public.people where active and verified), '[]'));
end $$;

-- Assign / release one person on several dates of one ticket.
create or replace function public.pt_ta_save(ticket_id bigint, msnv text, add_dates date[], remove_dates date[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  me public.profiles := private.me(); t public.tickets; pp public.people; d date; sl bigint; clash text;
  added date[] := '{}'; removed date[] := '{}'; fails jsonb := '{}'; today date := private.today();
begin
  select * into t from public.tickets where id = ticket_id for update;
  if t.id is null or t.status <> 'approved' then perform private.fail('Ca này không còn hoặc chưa được duyệt.'); end if;
  if not private.can_assign(t) then
    perform private.fail(format('Ca này thuộc phạm vi của %s. Bạn chỉ xem được.', coalesce(nullif(private.owner_names(t),''), 'TA khác'))); end if;
  select * into pp from public.people where people.msnv = pt_ta_save.msnv and active;
  if pp.msnv is null then perform private.fail('Không tìm thấy nhân viên part-time ' || msnv || '.'); end if;

  foreach d in array coalesce(remove_dates, '{}') loop
    update public.assignments a set released_at = now(), released_by = me.id, release_reason = 'TA bỏ xếp'
      from public.slots s
     where a.slot_id = s.id and s.ticket_id = t.id and s.work_date = d and a.msnv = pp.msnv and a.released_at is null
    returning s.id into sl;
    if sl is not null then
      update public.slots set status = 'open' where id = sl and status = 'filled';
      removed := removed || d; sl := null;
    end if;
  end loop;

  foreach d in array coalesce(add_dates, '{}') loop
    if d < today - 30 then fails := fails || jsonb_build_object(d::text, 'Ngày quá cũ'); continue; end if;
    if exists (select 1 from public.assignments a join public.slots s on s.id = a.slot_id
                where s.ticket_id = t.id and s.work_date = d and a.msnv = pp.msnv and a.released_at is null) then
      fails := fails || jsonb_build_object(d::text, 'Đã xếp người này'); continue; end if;
    select t2.code into clash
      from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t2 on t2.id = s.ticket_id
     where a.msnv = pp.msnv and a.released_at is null and t2.id <> t.id and s.work_date between d - 1 and d + 1
       and private.shift_range(s.work_date, t2.shift_start, t2.shift_end) && private.shift_range(d, t.shift_start, t.shift_end)
     limit 1;
    if clash is not null then fails := fails || jsonb_build_object(d::text, format('Trùng ca với %s ngày %s', clash, private.dm(d))); clash := null; continue; end if;
    select s.id into sl from public.slots s where s.ticket_id = t.id and s.work_date = d and s.status = 'open' order by s.seq limit 1 for update skip locked;
    if sl is null then fails := fails || jsonb_build_object(d::text, 'Hết slot'); continue; end if;
    insert into public.assignments (slot_id, msnv, assigned_by, assigned_by_name) values (sl, pp.msnv, me.id, me.display_name);
    update public.slots set status = 'filled' where id = sl;
    added := added || d; sl := null;
  end loop;

  if array_length(added,1) > 0 or array_length(removed,1) > 0 then
    update public.tickets set updated_at = now() where id = t.id;
    perform private.log(t.id, case when array_length(added,1) > 0 then 'assigned' else 'released' end,
      format('%s %s %s (%s) · %s%s', me.display_name,
             case when array_length(added,1) > 0 then 'xếp' else 'bỏ xếp' end, pp.full_name, pp.msnv, t.code,
             ' · ' || (select string_agg(private.dm(x), ', ' order by x) from unnest(added || removed) x)),
      jsonb_build_object('msnv', pp.msnv, 'added', to_jsonb(added), 'removed', to_jsonb(removed)),
      array[t.requester_id]);
  end if;
  return jsonb_build_object('ok', true, 'added', to_jsonb(added), 'removed', to_jsonb(removed), 'fails', fails, 'notHeld', '[]'::jsonb);
end $$;

-- ================================================================ Dashboard (same compact row format as Phase 1.0 + type + urgent)
create or replace function public.pt_dash() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền xem Dashboard.'); end if;
  return (
    with base as (
      select s.work_date, t.id, t.code, t.type::text ttype, d.urgent,
             coalesce(st.brand_code, 'AUD') brand, t.city, private.store_label(t) store,
             private.hhmm(t.shift_start) || '-' || private.hhmm(t.shift_end) shift,
             count(*) filter (where s.status = 'filled') f, count(*) filter (where s.status = 'open') o, count(*) filter (where s.status = 'cancelled') c
        from public.slots s join public.tickets t on t.id = s.ticket_id
        join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
        left join public.stores st on st.id = t.store_id
       where private.can_see(t)
       group by 1,2,3,4,5,6,7,8,9),
    dims as (select array_agg(distinct brand) b, array_agg(distinct city) ci, array_agg(distinct store) st, array_agg(distinct shift) sh, array_agg(distinct code) co, array_agg(distinct ttype) ty from base)
    select jsonb_build_object('ok', true, 'generated', to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'), 'today', private.today(),
      'brands', to_jsonb(coalesce(dims.b,'{}')), 'cities', to_jsonb(coalesce(dims.ci,'{}')), 'stores', to_jsonb(coalesce(dims.st,'{}')),
      'shifts', to_jsonb(coalesce(dims.sh,'{}')), 'codes', to_jsonb(coalesce(dims.co,'{}')), 'types', to_jsonb(coalesce(dims.ty,'{}')),
      'rows', coalesce((select jsonb_agg(jsonb_build_array(b.work_date, array_position(dims.b, b.brand) - 1, array_position(dims.ci, b.city) - 1,
                         array_position(dims.st, b.store) - 1, array_position(dims.sh, b.shift) - 1, array_position(dims.co, b.code) - 1,
                         b.f, b.o, b.c, array_position(dims.ty, b.ttype) - 1, case when b.urgent then 1 else 0 end) order by b.work_date) from base b), '[]'),
      'pending', (select count(*) from public.tickets t where t.status = 'pending' and private.can_see(t)))
    from dims);
end $$;

-- ================================================================ inbox + counters
create or replace function public.pt_inbox(lim int default 60) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  return jsonb_build_object('ok', true,
    'unread', (select count(*) from public.inbox where user_id = me.id and read_at is null),
    'items', coalesce((select jsonb_agg(x) from (
       select jsonb_build_object('id', l.id, 'ticket', l.ticket_id, 'code', t.code, 'action', l.action, 'message', l.message, 'by', l.actor_name,
              'at', to_char(l.created_at at time zone 'Asia/Ho_Chi_Minh','DD/MM HH24:MI'), 'read', i.read_at is not null, 'urgent', t.urgent) x
         from public.inbox i join public.ticket_log l on l.id = i.log_id left join public.tickets t on t.id = l.ticket_id
        where i.user_id = me.id order by l.created_at desc limit least(greatest(lim,1),200)) q), '[]'));
end $$;

create or replace function public.pt_inbox_read(ids bigint[] default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); n int;
begin
  update public.inbox set read_at = now() where user_id = me.id and read_at is null and (ids is null or log_id = any(ids));
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'marked', n);
end $$;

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
        where s.status = 'open' and s.work_date between today and today + 14 and t.status = 'approved' and private.can_assign(t)) else 0 end);
end $$;

-- ================================================================ expiry (pg_cron, daily)
create or replace function private.expire_pending() returns int
language plpgsql security definer set search_path = '' as $$
declare x public.tickets; n int := 0; today date := private.today();
begin
  update public.ticket_days d set expired = true
    from public.tickets t where t.id = d.ticket_id and t.status = 'pending' and d.work_date < today and not d.expired;
  for x in select * from public.tickets tk where tk.status = 'pending'
              and not exists (select 1 from public.ticket_days d where d.ticket_id = tk.id and d.work_date >= today and d.headcount > 0) loop
    update public.tickets set status = 'expired', updated_at = now() where id = x.id;
    perform private.log(x.id, 'expired', format('%s hết hạn vì chưa được duyệt trước ngày làm việc.', x.code), '{}',
                        array[x.requester_id] || private.users_with(array['hrbp']::public.user_role[]));
    n := n + 1;
  end loop;
  return n;
end $$;

-- ================================================================ Admin
create or replace function private.require_admin() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin if me.role <> 'admin' then perform private.fail('Chỉ Admin mới làm được thao tác này.'); end if; return me; end $$;

create or replace function public.pt_admin_data() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.require_admin();
begin
  return jsonb_build_object('ok', true,
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'name', p.display_name, 'role', p.role, 'kind', p.requester_kind,
        'store', s.name, 'dept', p.dept_code, 'region', p.region, 'leadId', p.lead_id, 'lead', l.display_name, 'active', p.active,
        'mustChange', p.must_change_pw, 'lastLogin', to_char(p.last_login_at at time zone 'Asia/Ho_Chi_Minh','DD/MM/YYYY HH24:MI')) order by p.role, p.display_name)
      from public.profiles p left join public.stores s on s.id = p.store_id left join public.profiles l on l.id = p.lead_id), '[]'),
    'responsibilities', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'taId', r.ta_id, 'ta', p.display_name, 'type', r.ticket_type, 'brand', r.brand_code, 'region', r.region) order by p.display_name, r.ticket_type, r.brand_code)
      from public.responsibilities r join public.profiles p on p.id = r.ta_id), '[]'),
    'brands', coalesce((select jsonb_agg(distinct brand_code) from public.stores), '[]'),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.starts_on desc) from public.events e), '[]'),
    'reasons', coalesce((select jsonb_agg(to_jsonb(r) order by r.sort, r.id) from public.reasons r), '[]'),
    'settings', coalesce((select jsonb_object_agg(key, value) from public.settings), '{}'),
    'syncRuns', coalesce((select jsonb_agg(to_jsonb(x)) from (select * from public.sync_runs order by started_at desc limit 15) x), '[]'),
    'stores', (select count(*) from public.stores), 'people', (select count(*) from public.people where active));
end $$;

create or replace function public.pt_admin_profile_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin(); target uuid := (p->>'id')::uuid; r public.user_role := (p->>'role')::public.user_role;
begin
  if target = me.id and (r <> 'admin' or not coalesce((p->>'active')::boolean, true)) then perform private.fail('Không thể tự hạ quyền hoặc khóa chính mình.'); end if;
  update public.profiles set
    display_name   = coalesce(nullif(btrim(p->>'name'),''), display_name),
    role           = r,
    requester_kind = case when r = 'requester' then (p->>'kind')::public.requester_kind end,
    store_id       = case when r = 'requester' and p->>'kind' = 'store' then (select id from public.stores where name = p->>'store') end,
    dept_code      = nullif(p->>'dept',''),
    region         = nullif(p->>'region',''),
    lead_id        = case when r = 'ta' then nullif(p->>'leadId','')::uuid end,
    active         = coalesce((p->>'active')::boolean, true)
  where id = target;
  if not found then perform private.fail('Không tìm thấy tài khoản.'); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.pt_admin_resp_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin(); rid bigint;
begin
  if not exists (select 1 from public.profiles where id = (p->>'taId')::uuid and role in ('ta','ta_lead')) then perform private.fail('Người phụ trách phải là TA hoặc TA Lead.'); end if;
  insert into public.responsibilities (ta_id, ticket_type, brand_code, region)
  values ((p->>'taId')::uuid, (p->>'type')::public.ticket_type, coalesce(nullif(upper(btrim(p->>'brand')),''),'*'), coalesce(nullif(p->>'region',''),'*'))
  on conflict (ta_id, ticket_type, brand_code, region) do update set brand_code = excluded.brand_code
  returning id into rid;
  return jsonb_build_object('ok', true, 'id', rid);
end $$;

create or replace function public.pt_admin_resp_delete(rid bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin();
begin delete from public.responsibilities where id = rid; return jsonb_build_object('ok', true); end $$;

create or replace function public.pt_admin_event_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin(); eid bigint := nullif(p->>'id','')::bigint;
begin
  if eid is null then
    insert into public.events (name, starts_on, ends_on, position, enabled)
    values (btrim(p->>'name'), (p->>'starts_on')::date, (p->>'ends_on')::date, coalesce(nullif(btrim(p->>'position'),''),'Sale Project Staff'), coalesce((p->>'enabled')::boolean,false))
    returning id into eid;
  else
    update public.events set name = btrim(p->>'name'), starts_on = (p->>'starts_on')::date, ends_on = (p->>'ends_on')::date,
      position = coalesce(nullif(btrim(p->>'position'),''),'Sale Project Staff'), enabled = coalesce((p->>'enabled')::boolean,false) where id = eid;
  end if;
  return jsonb_build_object('ok', true, 'id', eid);
end $$;

create or replace function public.pt_admin_reason_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin(); rid bigint := nullif(p->>'id','')::bigint;
begin
  if rid is null then
    insert into public.reasons (label, scope, note_required, sort, active)
    values (btrim(p->>'label'), p->>'scope', coalesce((p->>'note_required')::boolean,false), coalesce((p->>'sort')::int,100), coalesce((p->>'active')::boolean,true)) returning id into rid;
  else
    update public.reasons set label = btrim(p->>'label'), scope = p->>'scope', note_required = coalesce((p->>'note_required')::boolean,false),
      sort = coalesce((p->>'sort')::int,100), active = coalesce((p->>'active')::boolean,true) where id = rid;
  end if;
  return jsonb_build_object('ok', true, 'id', rid);
end $$;

create or replace function public.pt_admin_setting_save(k text, v jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin();
begin
  insert into public.settings (key, value) values (k, v) on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end $$;

-- ================================================================ grants
revoke all on all functions in schema public from public, anon;
revoke all on all functions in schema private from public, anon;
grant usage on schema private to service_role;
grant execute on all functions in schema private to service_role;
grant execute on all functions in schema public to authenticated, service_role;
grant execute on function public.pt_public_meta() to anon;
grant all on all tables in schema public to service_role;
