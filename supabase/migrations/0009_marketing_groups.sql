-- Marketing logs in as one of two brand groups (16/12/2026). settings.depts = [[name, code, username, [brand codes]], ...]
-- Empty brand list = all brands (until the groups are defined). Default PIN 123456, changed at first login.
update public.settings set value = '[["Marketing – Nhóm 1","MKT1","dept-mkt-1",[]],["Marketing – Nhóm 2","MKT2","dept-mkt-2",[]]]'::jsonb
 where key = 'depts' and value = '[["Marketing","MKT","dept-mkt"]]'::jsonb;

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

revoke all on function private.create_ticket(public.profiles, jsonb, text) from public, anon, authenticated;
grant execute on function public.pt_session() to authenticated;
