-- 0017: Sale Project run by HR + the Operations Project Team (18/12/2026, decisions § N).
--  * HRBP / Manager / Admin create Sale Projects: name, dates, City (sets the region), Location, on/off.
--  * Project Team members (personal company email, requester kind 'project', see 0016) request part-timers for an open
--    Sale Project, choosing a position from an editable list (settings.sp_positions, starts Cashier + Project Team).
--  * Stores and Marketing no longer request Sale Project. Tickets have no store: label = event · location, brand 'SP'.
-- Needs 0016 first. Replaces create_ticket (0009), pt_session (0009), pt_meta (0011), store_month_usage (0014),
-- pt_forgot (0012), pt_dash + mirror_slots (0010): re-run this file after any of those. Safe to re-run.

alter table public.events add column if not exists city text;
alter table public.events add column if not exists region text check (region in ('North','South'));
alter table public.events add column if not exists location text;
alter table public.events add column if not exists updated_by uuid references public.profiles(id);
alter table public.events add column if not exists updated_at timestamptz not null default now();

insert into public.settings (key, value) values ('sp_positions', '["Cashier","Project Team"]'::jsonb) on conflict (key) do nothing;

-- a Sale Project ticket from the Project Team has no store
do $$ declare c record; begin
  for c in select conname from pg_constraint where conrelid = 'public.tickets'::regclass and contype = 'c'
            and pg_get_constraintdef(oid) ilike '%store_id IS NOT NULL%' and pg_get_constraintdef(oid) not ilike '%sale_project%' loop
    execute format('alter table public.tickets drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conrelid = 'public.tickets'::regclass and conname = 'tickets_store_needed') then
    alter table public.tickets add constraint tickets_store_needed check (type in ('audit','sale_project') or store_id is not null);
  end if;
end $$;

create or replace function private.store_label(t public.tickets) returns text
language sql stable security definer set search_path = '' as $$
  select case when t.store_id is not null then (select name from public.stores where id = t.store_id)
              when t.type = 'sale_project' then (select e.name || coalesce(' · ' || nullif(e.location, ''), '') from public.events e where e.id = t.event_id)
              else 'AUDIT POOL ' || t.city end $$;

-- ---------------------------------------------------------------- HR: Sale Projects
create or replace function private.require_sp_admin() returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin if me.role not in ('admin','manager','hrbp') then perform private.fail('Chỉ HRBP, Manager hoặc Admin mới quản lý Sale Project.'); end if; return me; end $$;

create or replace function public.pt_sp_events() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.require_sp_admin();
begin
  return jsonb_build_object('ok', true,
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'starts_on', e.starts_on, 'ends_on', e.ends_on, 'city', e.city, 'region', e.region,
        'location', e.location, 'enabled', e.enabled,
        'tickets', (select count(*) from public.tickets t where t.event_id = e.id and t.status in ('pending','approved')),
        'slots', (select coalesce(sum(d.headcount), 0) from public.ticket_days d join public.tickets t on t.id = d.ticket_id where t.event_id = e.id and t.status in ('pending','approved')),
        'updatedBy', (select display_name from public.profiles where id = e.updated_by)) order by e.enabled desc, e.starts_on desc) from public.events e), '[]'),
    'positions', coalesce(private.setting('sp_positions'), '[]'),
    'cities', coalesce((select jsonb_agg(jsonb_build_array(city, region) order by city) from (select distinct on (city) city, region from public.stores order by city, region) c), '[]'),
    'projectTeam', (select count(*) from public.profiles where role = 'requester' and requester_kind::text = 'project' and active));
end $$;

create or replace function public.pt_admin_event_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_sp_admin(); eid bigint := nullif(p->>'id','')::bigint;
  nm text := btrim(coalesce(p->>'name','')); cty text := btrim(coalesce(p->>'city','')); loc text := left(btrim(coalesce(p->>'location','')), 120);
  s date; e date; rg text;
begin
  if nm = '' then perform private.fail('Vui lòng nhập tên Sale Project.'); end if;
  begin s := (p->>'starts_on')::date; e := (p->>'ends_on')::date; exception when others then perform private.fail('Ngày không hợp lệ.'); end;
  if s is null or e is null or e < s then perform private.fail('Ngày kết thúc phải từ ngày bắt đầu trở đi.'); end if;
  select region into rg from public.stores where city = cty group by region order by count(*) desc limit 1;
  if rg is null then perform private.fail('Vui lòng chọn Tỉnh / Thành có trong danh sách cửa hàng.'); end if;
  if loc = '' then perform private.fail('Vui lòng nhập địa điểm (VD: SECC Q7, Hall B).'); end if;
  if eid is null then
    insert into public.events (name, starts_on, ends_on, position, enabled, city, region, location, updated_by)
    values (nm, s, e, 'Sale Project Staff', coalesce((p->>'enabled')::boolean, false), cty, rg, loc, me.id) returning id into eid;
  else
    update public.events set name = nm, starts_on = s, ends_on = e, enabled = coalesce((p->>'enabled')::boolean, false),
      city = cty, region = rg, location = loc, updated_by = me.id, updated_at = now() where id = eid;
    if not found then perform private.fail('Không tìm thấy Sale Project.'); end if;
  end if;
  return jsonb_build_object('ok', true, 'id', eid, 'region', rg);
end $$;

create or replace function public.pt_sp_positions_save(list jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_sp_admin(); clean jsonb;
begin
  select coalesce(jsonb_agg(v order by o), '[]') into clean from (
    select distinct on (lower(btrim(x))) left(btrim(x), 60) v, min(n) over (partition by lower(btrim(x))) o
      from jsonb_array_elements_text(case when jsonb_typeof(list) = 'array' then list else '[]'::jsonb end) with ordinality a(x, n)
     where btrim(x) <> '') q;
  if jsonb_array_length(clean) = 0 then perform private.fail('Cần ít nhất 1 vị trí.'); end if;
  insert into public.settings (key, value) values ('sp_positions', clean) on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true, 'positions', clean);
end $$;

-- ---------------------------------------------------------------- create_ticket (0009) + Project Team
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
  sp_pos text; pos text; positions jsonb := private.setting('positions', '{}'::jsonb); grp_brands jsonb;
begin
  -- type
  ttype := case when req.requester_kind::text = 'project' or coalesce(p->>'type','') = 'sale_project' then 'sale_project'::public.ticket_type
                when req.requester_kind = 'audit' then 'audit'
                when req.requester_kind = 'marketing' then 'marketing'
                else 'store' end;
  if ttype = 'sale_project' and req.requester_kind = 'audit' then perform private.fail('Tài khoản Audit không tạo được yêu cầu Sale Project.'); end if;
  -- 0017: Sale Project requests come from the Operations Project Team only (stores and Marketing no longer pick a Sale Project)
  if ttype = 'sale_project' and mode = 'request' and req.requester_kind::text <> 'project' then
    perform private.fail('Yêu cầu Sale Project do Project Team gửi.'); end if;

  -- shift
  begin s_start := (p->>'start')::time; s_end := (p->>'end')::time;
  exception when others then perform private.fail('Giờ ca không hợp lệ.'); end;
  if s_start is null or s_end is null then perform private.fail('Vui lòng chọn giờ ca.'); end if;
  if s_start = s_end then perform private.fail('Giờ bắt đầu và kết thúc không được trùng nhau.'); end if;

  -- event
  if ttype = 'sale_project' then
    select * into ev from public.events where id = nullif(p->>'eventId','')::bigint;
    if ev.id is null or (not ev.enabled and mode = 'request') then perform private.fail('Sự kiện Sale Project chưa mở hoặc không tồn tại.'); end if;
    if req.requester_kind::text = 'project' then
      if ev.region is null or coalesce(ev.location,'') = '' then perform private.fail('Sale Project này chưa có Tỉnh / Thành hoặc địa điểm. Vui lòng báo HR.'); end if;
      sp_pos := btrim(coalesce(p->>'position',''));
      if sp_pos = '' then perform private.fail('Vui lòng chọn vị trí (Cashier / Project Team…).'); end if;
      if not (coalesce(private.setting('sp_positions'), '[]'::jsonb) ? sp_pos) then perform private.fail('Vị trí không có trong danh sách Sale Project.'); end if;
    end if;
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
  elsif ttype = 'sale_project' and req.requester_kind::text = 'project' then
    null;                                            -- no store: the event's city / location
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

  pos := case when sp_pos is not null then sp_pos when ttype = 'sale_project' then ev.position else coalesce(positions->>ttype::text, 'Part-time Staff') end;

  insert into public.tickets (type, event_id, requester_id, created_by, requester_label, region, city, store_id, brand_code, position,
                              shift_start, shift_end, reason, note, urgent, urgent_reason, backdate, backdate_ref, status, decided_by, decided_at)
  values (ttype, ev.id, req.id, (select auth.uid()),
          case req.requester_kind::text when 'store' then 'Cửa hàng ' || st.name when 'audit' then 'Audit: ' || req.display_name
                                         when 'project' then 'Project Team: ' || req.display_name else 'Bộ phận: ' || req.display_name end,
          case when ttype = 'audit' then regions[1] when st.id is null and ttype = 'sale_project' then ev.region else st.region end,
          case when ttype = 'audit' then (case when array_length(cities,1) = 1 then cities[1] else 'miền ' || case regions[1] when 'North' then 'Bắc' else 'Nam' end end) when st.id is null and ttype = 'sale_project' then ev.city else st.city end,
          case when ttype = 'audit' then null else st.id end,
          case when ttype = 'audit' then 'AUD' when st.id is null and ttype = 'sale_project' then 'SP' else st.brand_code end,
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
    case when ttype = 'audit' then (select jsonb_agg(name) from public.stores where id = any(pool)) else jsonb_build_array(coalesce(st.name, private.store_label(t))) end);
end $$;

-- ---------------------------------------------------------------- session (0009) + role 'project'
create or replace function public.pt_session() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); st public.stores;
begin
  update public.profiles set last_login_at = now() where id = me.id;
  select * into st from public.stores where id = me.store_id;
  return jsonb_build_object('ok', true, 'session', jsonb_build_object(
    'id', me.id, 'role', case when me.role = 'requester' then case me.requester_kind::text when 'store' then 'store' when 'audit' then 'audit' when 'project' then 'project' else 'dept' end else me.role::text end,
    'userRole', me.role, 'kind', me.requester_kind, 'name', me.display_name, 'account', me.username,
    'lead', me.role in ('ta_lead','manager','admin'), 'region', me.region, 'code', me.dept_code,
    'brand', st.brand_code, 'city', st.city, 'store', st.name, 'storeId', st.id,
    'group', (select g->>0 from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = me.username limit 1),
    'brands', coalesce((select g->3 from jsonb_array_elements(coalesce(private.setting('depts'), '[]'::jsonb)) g where g->>2 = me.username and jsonb_typeof(g->3) = 'array' limit 1), '[]'::jsonb),
    'mustChange', me.must_change_pw));
end $$;

-- ---------------------------------------------------------------- meta (0011) + events for the Project Team only, SP positions
create or replace function public.pt_meta() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); today date := private.today();
begin
  return jsonb_build_object('ok', true, 'today', today, 'firstDate', today + 1,
    'lastDate', today + coalesce((private.setting('horizon_days','180'))::int, 180),
    'urgentDays', coalesce((private.setting('urgent_days','2'))::int, 2),
    'maxHc', coalesce((private.setting('max_headcount','10'))::int, 10),
    'maxDays', coalesce((private.setting('max_days_per_ticket','15'))::int, 15),
    'maxHoursMonth', coalesce((private.setting('max_hours_month','94'))::numeric, 94),
    'maxAuditStores', coalesce((private.setting('max_audit_stores','30'))::int, 30),
    'auditBrand', 'AUD',
    'quickShifts', coalesce(private.setting('quick_shifts'), '[]'),
    'brandNames', coalesce((select jsonb_object_agg(brand_code, brand_name) from (select distinct on (brand_code) brand_code, coalesce(brand_name, brand_code) brand_name from public.stores order by brand_code) b), '{}'),
    'stores', coalesce((select jsonb_agg(jsonb_build_array(brand_code, city, name, region, mall_code) order by name) from public.stores where status not ilike 'closed%'), '[]'),
    'reasons', coalesce((select jsonb_agg(jsonb_build_object('reason', label, 'scope', scope, 'noteRequired', note_required) order by sort, id) from public.reasons where active), '[]'),
    -- 0017: open Sale Projects are offered to the Project Team only
    'events', case when me.requester_kind::text = 'project' then coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'from', starts_on, 'to', ends_on,
                          'city', city, 'region', region, 'location', location) order by starts_on)
                          from public.events where enabled and ends_on >= today and region is not null), '[]') else '[]'::jsonb end,
    'spPositions', coalesce(private.setting('sp_positions'), '[]'),
    'positions', coalesce(private.setting('positions'), '{}'),
    'depts', coalesce(private.setting('depts'), '[]'),
    'role', me.role, 'kind', me.requester_kind);
end $$;

-- ---------------------------------------------------------------- month usage (0014): a Sale Project counts its own tickets
create or replace function private.store_month_usage(t public.tickets) returns jsonb
language sql stable security definer set search_path = '' as $$
  with months as (
    select distinct date_trunc('month', work_date)::date m from public.ticket_days
     where ticket_id = t.id and (headcount > 0 or requested > 0)),
  rel as (                                   -- tickets of the same store (or overlapping audit pools)
    select x.id, x.status from public.tickets x
     where x.status in ('pending','approved')
       and case when t.type = 'sale_project' and t.store_id is null then x.type = 'sale_project' and x.event_id = t.event_id
                when t.store_id is not null then x.store_id = t.store_id
                else x.type = 'audit' and exists (select 1 from public.ticket_stores a join public.ticket_stores b on b.store_id = a.store_id
                                                   where a.ticket_id = x.id and b.ticket_id = t.id) end),
  req as (
    select mo.m, sum(d.headcount) shifts, sum(d.headcount) filter (where r.status = 'pending') pend, count(distinct r.id) tickets
      from months mo join public.ticket_days d on date_trunc('month', d.work_date)::date = mo.m and d.headcount > 0
      join rel r on r.id = d.ticket_id group by mo.m),
  asg as (
    select mo.m, count(a.id) shifts, count(distinct a.msnv) people
      from months mo join public.slots s on date_trunc('month', s.work_date)::date = mo.m and s.status <> 'cancelled'
      join rel r on r.id = s.ticket_id and r.status = 'approved'
      join public.assignments a on a.slot_id = s.id and a.released_at is null group by mo.m)
  select coalesce(jsonb_agg(jsonb_build_object('m', to_char(mo.m, 'YYYY-MM'),
           'req', coalesce(q.shifts, 0), 'pending', coalesce(q.pend, 0), 'tickets', coalesce(q.tickets, 0),
           'filled', coalesce(g.shifts, 0), 'people', coalesce(g.people, 0)) order by mo.m), '[]')
    from months mo left join req q on q.m = mo.m left join asg g on g.m = mo.m $$;

-- ---------------------------------------------------------------- forgot (0012): Project Team has a password, not a PIN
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
                   case when pr.role = 'requester' and pr.requester_kind::text not in ('audit','project') then 'mã PIN' else 'mật khẩu' end,
                   case when nt <> '' then ' · ghi chú: ' || nt else '' end),
            jsonb_build_object('requestId', rid, 'profileId', pr.id))
    returning id into lid;
    insert into public.inbox (user_id, log_id)
    select id, lid from public.profiles where role = 'admin' and active on conflict do nothing;
  end if;
  return done;
end $$;

-- ---------------------------------------------------------------- dashboard (0010): brand from the ticket when there is no store
create or replace function public.pt_dash() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền xem Dashboard.'); end if;
  return (
    with base as (
      select s.work_date, t.id, t.code, t.type::text ttype, d.urgent,
             coalesce(st.brand_code, t.brand_code) brand, t.city, private.store_label(t) store,
             private.hhmm(t.shift_start) || '-' || private.hhmm(t.shift_end) shift,
             count(*) filter (where s.status = 'filled') f, count(*) filter (where s.status = 'open') o, count(*) filter (where s.status = 'cancelled') c
        from public.slots s join public.tickets t on t.id = s.ticket_id
        join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
        left join public.stores st on st.id = t.store_id
       where private.can_see(t)
       group by 1,2,3,4,5,6,7,8,9),
    dims as (select array_agg(distinct brand) b, array_agg(distinct city) ci, array_agg(distinct store) st, array_agg(distinct shift) sh, array_agg(distinct code) co, array_agg(distinct ttype) ty from base),
    ftc as (select t.code, (private.ft_summary(t)->>'n')::int n
              from public.tickets t where t.id in (select distinct id from base))
    select jsonb_build_object('ok', true, 'generated', to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'), 'today', private.today(),
      'brands', to_jsonb(coalesce(dims.b,'{}')), 'cities', to_jsonb(coalesce(dims.ci,'{}')), 'stores', to_jsonb(coalesce(dims.st,'{}')),
      'shifts', to_jsonb(coalesce(dims.sh,'{}')), 'codes', to_jsonb(coalesce(dims.co,'{}')), 'types', to_jsonb(coalesce(dims.ty,'{}')),
      'rows', coalesce((select jsonb_agg(jsonb_build_array(b.work_date, array_position(dims.b, b.brand) - 1, array_position(dims.ci, b.city) - 1,
                         array_position(dims.st, b.store) - 1, array_position(dims.sh, b.shift) - 1, array_position(dims.co, b.code) - 1,
                         b.f, b.o, b.c, array_position(dims.ty, b.ttype) - 1, case when b.urgent then 1 else 0 end) order by b.work_date) from base b), '[]'),
      'pending', (select count(*) from public.tickets t where t.status = 'pending' and private.can_see(t)),
      'ftCodes', coalesce((select jsonb_object_agg(code, n) from ftc where n > 0), '{}'),
      'ftTotal', (select count(*) from public.ft_open_requests),
      'ftLate', (select count(*) from public.ft_open_requests f where private.ft_is_late(f)),
      'ftStores', (select count(distinct store_id) from public.ft_open_requests),
      'ftSynced', (select to_char(max(finished_at) at time zone 'Asia/Ho_Chi_Minh', 'DD/MM HH24:MI') from public.sync_runs where kind = 'fulltime' and ok))
    from dims);
end $$;

-- ---------------------------------------------------------------- mirror (0010): Sale Project label when there is no store
create or replace view public.mirror_slots with (security_invoker = true) as
select t.code as ticket_code, t.id as ticket_id, t.type::text as ticket_type, t.status::text as ticket_status,
       to_char(t.created_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as request_date,
       to_char(t.updated_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as last_update,
       coalesce(t.legacy_code, t.code) as request_code,
       coalesce(s.legacy_id, t.code || '_' || to_char(s.work_date, 'YYYYMMDD') || '_' || lpad(s.seq::text, 2, '0')) as request_id,
       t.brand_code as brand, st.brand_code as store_brand, t.city, t.region,
       coalesce(st.name, case when t.type = 'sale_project' then ev.name || coalesce(' · ' || nullif(ev.location, ''), '') else 'AUDIT POOL ' || t.city end) as store,
       (select string_agg(x.name, '; ' order by x.name) from public.ticket_stores ts join public.stores x on x.id = ts.store_id where ts.ticket_id = t.id) as pool_stores,
       to_char(t.shift_start, 'HH24:MI') as std_start, to_char(t.shift_end, 'HH24:MI') as std_end,
       s.work_date, s.seq, s.status::text as slot_status, t.position, ev.name as event_name,
       t.reason, t.note, d.urgent, t.urgent_reason, t.backdate, t.backdate_ref, t.requester_label,
       a.msnv, p.full_name, p.phone,
       to_char(a.assigned_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as assigned_time, a.assigned_by_name as ta_incharge,
       s.cancel_reason, t.ft_at_submit
  from public.slots s
  join public.tickets t on t.id = s.ticket_id
  join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
  left join public.stores st on st.id = t.store_id
  left join public.events ev on ev.id = t.event_id
  left join public.assignments a on a.slot_id = s.id and a.released_at is null
  left join public.people p on p.msnv = a.msnv;
revoke all on public.mirror_slots from anon, authenticated;
grant select on public.mirror_slots to service_role;

revoke all on function public.pt_sp_events(), public.pt_sp_positions_save(jsonb) from public, anon;
grant execute on function public.pt_sp_events(), public.pt_sp_positions_save(jsonb), public.pt_admin_event_save(jsonb), public.pt_session(),
  public.pt_meta(), public.pt_dash() to authenticated;
revoke all on function private.create_ticket(public.profiles, jsonb, text) from public, anon, authenticated;
revoke all on schema private from public, anon, authenticated;
