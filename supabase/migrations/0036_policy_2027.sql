-- 0036: part-time policy 2027 (PNS "Quy định … Cộng tác viên mùa vụ", in force 01/01/2027; Luan 30/12/2026).
--   Four hourly rates (day, night, holiday, holiday night) replace rate x multiplier for days covered by a row that has them. Hours are rounded once per shift to 0.5.
--   Night allowance: more than 2 night hours in a shift = 50,000 on top; part of w_pay / a_pay, also kept in w_allow / a_allow.
--   Converted hours of such a row = price of the hour / its day price (night 36/28, holiday 2, holiday night 2.5); the multipliers only serve days before 2027 (Luan 30/12 19:10).
--   Monthly limit stays in converted hours: 90, or 84 for someone with a shift in Ha Long (Quang Ninh) that month.
--   Income over pay_threshold (2,530,000 from 01/2027) is a red warning for TA, HRBP and C&B, never a block. December 2026 is untouched.
--   Optician: a position OWNDAYS stores can request. Dated holidays can be saved as a range.
-- Needs 0011-0035. After re-running 0011, 0013, 0017, 0019, 0022 or 0023, run this again. Safe to re-run.

alter table public.pay_rates add column if not exists rate_night int check (rate_night > 0), add column if not exists rate_hol int check (rate_hol > 0),
  add column if not exists rate_hol_night int check (rate_hol_night > 0), add column if not exists night_allow int not null default 0 check (night_allow >= 0),
  add column if not exists night_allow_over numeric not null default 2;
alter table public.att_lines add column if not exists w_allow int not null default 0, add column if not exists a_allow int not null default 0;
insert into public.settings (key, value) values ('max_hours_month_hl', '84'), ('pay_threshold_from', '"2027-01-01"'), ('optician_brands', '["ODS"]') on conflict (key) do nothing;
update public.settings set value = '2530000' where key = 'pay_threshold' and value = '0';

-- the policy's price list
update public.pay_rates set rate_night = 36000, rate_hol = 56000, rate_hol_night = 70000, night_allow = 50000, note = 'Quy định 2027 · Cửa hàng, khu vực khác'
 where positions = '{}' and areas = '{}' and valid_from = '2027-01-01' and rate = 28000 and rate_night is null;
update public.pay_rates set positions = '{}', rate_night = 40000, rate_hol = 60000, rate_hol_night = 75000, night_allow = 50000, note = 'Quy định 2027 · Hạ Long'
 where areas = '{"Quảng Ninh"}' and valid_from = '2027-01-01' and rate = 30000 and rate_night is null;
update public.pay_rates set valid_to = '2026-12-31' where positions = '{audit}' and areas = '{}' and valid_from is null and valid_to is null and rate_night is null;
insert into public.pay_rates (positions, areas, rate, rate_night, rate_hol, rate_hol_night, valid_from, note)
select v.p, '{}', v.a, v.b, v.c, v.d, '2027-01-01', v.n from (values
  ('{audit}'::text[], 30000, 40000, 60000, 75000, 'Quy định 2027 · Kiểm kê'), ('{optician}', 60000, 75000, 120000, 140000, 'Quy định 2027 · Optician')) v(p, a, b, c, d, n)
 where not exists (select 1 from public.pay_rates r where r.positions = v.p and r.valid_from >= '2027-01-01');

-- monthly limit of a person in the month of d; city = the shift about to be added
create or replace function private.hours_cap(m text, d date, city text default null) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when d >= '2027-01-01' and (city = 'Quảng Ninh' or exists (
      select 1 from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
       where a.msnv = m and a.released_at is null and t.city = 'Quảng Ninh' and s.work_date >= date_trunc('month', d)::date and s.work_date < (date_trunc('month', d) + interval '1 month')::date))
    then least(private.num_setting('max_hours_month', 90), private.num_setting('max_hours_month_hl', 84)) else private.num_setting('max_hours_month', 90) end $$;
-- income limit that applies to a month; 0 = none
create or replace function private.pay_cap(d date) returns numeric
language sql stable security definer set search_path = '' as $$
  select case when date_trunc('month', d)::date >= coalesce((select (value #>> '{}')::date from public.settings where key = 'pay_threshold_from'), '2027-01-01')
              then private.num_setting('pay_threshold', 0) else 0 end $$;
-- months (YYYY-MM) of the given days in which the person's worked + planned income passes the limit. No amounts: TA may see this.
create or replace function private.income_over(m text, ds date[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_char(mo, 'YYYY-MM') order by mo), '[]') from (select distinct date_trunc('month', x)::date mo from unnest(ds) x) q
   where private.pay_cap(mo) > 0 and private.pay_cap(mo) <
     (select coalesce(sum(case when l.id is not null and coalesce(l.adj_in, l.scan_in) is not null and coalesce(l.adj_out, l.scan_out) is not null then l.w_pay
               else (select (private.att_hours(lower(r), upper(r), private.rate_group(t), t.city)).pay from private.shift_range(s.work_date, t.shift_start, t.shift_end) r) end), 0)
        from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id left join public.att_lines l on l.assignment_id = a.id and l.kind = 'shift'
       where a.msnv = m and a.released_at is null and s.work_date >= mo and s.work_date < (mo + interval '1 month')::date)
     + (select coalesce(sum(l.w_pay), 0) from public.att_lines l join public.att_batches b on b.id = l.batch_id where l.msnv = m and l.kind <> 'shift' and b.month = mo) $$;

CREATE OR REPLACE FUNCTION private.rate_group(t tickets)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case when t.type = 'sale_project' then 'sp:' || t.position when t.type = 'store' and t.position = 'Optician' then 'optician' else t.type::text end $function$;

drop function if exists private.att_hours(timestamp, timestamp, text, text);
create function private.att_hours(a timestamp, b timestamp, grp text, area text,
  out reg_day numeric, out reg_night numeric, out hol_day numeric, out hol_night numeric, out conv numeric, out pay int, out allow int)
language plpgsql stable security definer set search_path = '' as $$
declare f_rd numeric; f_rn numeric; f_hd numeric; f_hn numeric; seg record; c numeric := 0; h numeric := 0; x numeric; money numeric := 0; f numeric; pr public.pay_rates; four boolean := false; al int := 0; al_over numeric := 2;
begin
  reg_day := 0; reg_night := 0; hol_day := 0; hol_night := 0; conv := 0; pay := 0; allow := 0;
  if a is null or b is null or b <= a then return; end if;
  select max(factor) filter (where bucket = 'reg_day'), max(factor) filter (where bucket = 'reg_night'),
         max(factor) filter (where bucket = 'hol_day'), max(factor) filter (where bucket = 'hol_night')
    into f_rd, f_rn, f_hd, f_hn from public.hour_multipliers;
  f_rd := coalesce(f_rd, 1); f_rn := coalesce(f_rn, 1.5); f_hd := coalesce(f_hd, 3); f_hn := coalesce(f_hn, f_hd);
  for seg in select * from private.split_minutes(a, b) loop
    x := seg.minutes / 60;
    f := case when seg.holiday and seg.night then f_hn when seg.holiday then f_hd when seg.night then f_rn else f_rd end;
    if seg.holiday and seg.night then hol_night := hol_night + x;
    elsif seg.holiday then hol_day := hol_day + x;
    elsif seg.night then reg_night := reg_night + x;
    else reg_day := reg_day + x; end if;
    select r.* into pr from public.pay_rates r where r.id = (private.rate_row(grp, area, seg.d)).id;
    if pr.rate_night is not null then
      four := true;
      f := (case when seg.holiday and seg.night then pr.rate_hol_night when seg.holiday then pr.rate_hol when seg.night then pr.rate_night else pr.rate end)::numeric / pr.rate;
    end if;
    c := c + x * f; h := h + x; money := money + x * f * coalesce(pr.rate, 0);
    if seg.night and coalesce(pr.night_allow, 0) > al then al := pr.night_allow; al_over := pr.night_allow_over; end if;
  end loop;
  conv := private.round_step(c);
  if reg_night + hol_night > al_over then allow := al; end if;
  -- price list: hours rounded to 0.5 x the shift's average rate; before 2027: rounded converted hours x rate
  pay := case when four and h > 0 then round(private.round_step(h) * money / h) when c > 0 then round(conv * money / c) else 0 end + allow;
  reg_day := round(reg_day, 2); reg_night := round(reg_night, 2); hol_day := round(hol_day, 2); hol_night := round(hol_night, 2);
end $$;

CREATE OR REPLACE FUNCTION private.att_calc(lid bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l public.att_lines; ein timestamp; eout timestamp; ai timestamp; ao timestamp; wo timestamp; w record; ac record; rr record; planned numeric := 0;
begin
  select * into l from public.att_lines where id = lid;
  if l.id is null then return; end if;
  ein := coalesce(l.adj_in, l.scan_in); eout := coalesce(l.adj_out, l.scan_out);
  if l.kind = 'shift' then
    planned := (private.att_hours(l.std_start, l.std_end, l.rate_group, l.area)).conv;
    ai := greatest(ein, l.std_start); ao := eout;
    wo := case when l.override_actual then eout else least(eout, l.std_end) end;
  elsif l.kind = 'extra' then
    ai := ein; ao := eout; wo := case when l.override_actual then eout end;
  end if;
  -- greatest()/least() skip NULLs: without both In and Out nothing is paid until TA resolves it
  if ein is null or eout is null then ai := null; ao := null; wo := null; end if;
  select * into ac from private.att_hours(ai, ao, l.rate_group, l.area);
  select * into w  from private.att_hours(ai, wo, l.rate_group, l.area);
  select * into rr from private.rate_row(l.rate_group, l.area, l.work_date);
  update public.att_lines set
    w_reg_day = w.reg_day, w_reg_night = w.reg_night, w_hol_day = w.hol_day, w_hol_night = w.hol_night, w_conv = w.conv, w_pay = w.pay, w_allow = coalesce(w.allow, 0),
    a_reg_day = ac.reg_day, a_reg_night = ac.reg_night, a_hol_day = ac.hol_day, a_hol_night = ac.hol_night, a_conv = ac.conv, a_pay = ac.pay, a_allow = coalesce(ac.allow, 0),
    planned_conv = coalesce(planned, 0), rate_id = rr.id, rate = rr.rate, updated_at = now()
  where id = lid;
end $function$;

CREATE OR REPLACE FUNCTION private.att_line_json(l att_lines, pay boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('id', l.id, 'kind', l.kind, 'msnv', l.msnv, 'name', coalesce(p.full_name, '(chưa có trong danh sách)'),
    'date', l.work_date, 'stdStart', private.att_ts(l.std_start), 'stdEnd', private.att_ts(l.std_end),
    'ticket', l.ticket_id, 'code', t.code, 'place', case when t.id is not null then private.store_label(t) end,
    'scanIn', private.att_ts(l.scan_in), 'scanOut', private.att_ts(l.scan_out), 'inSrc', l.in_src, 'outSrc', l.out_src,
    'extra', (select coalesce(jsonb_agg(private.att_ts(x) order by x), '[]') from unnest(l.extra_scans) x),
    'outside', (select coalesce(jsonb_agg(private.att_ts(x) order by x), '[]') from unnest(l.outside_scans) x),
    'flags', to_jsonb(l.flags), 'b2b', l.b2b_state,
    'adjIn', private.att_ts(l.adj_in), 'adjOut', private.att_ts(l.adj_out), 'adjReason', l.adj_reason, 'adjBy', l.adj_by_name, 'adjAt', l.adj_at,
    'override', l.override_actual, 'adjRole', l.adj_role, 'log', l.adj_log, 'taNote', l.ta_note,
    'w', jsonb_build_object('rd', l.w_reg_day, 'rn', l.w_reg_night, 'hd', l.w_hol_day, 'hn', l.w_hol_night, 'conv', l.w_conv),
    'a', jsonb_build_object('rd', l.a_reg_day, 'rn', l.a_reg_night, 'hd', l.a_hol_day, 'hn', l.a_hol_night, 'conv', l.a_conv),
    'planned', l.planned_conv,
    'pay', case when pay then jsonb_build_object('w', l.w_pay, 'a', l.a_pay, 'rate', l.rate, 'wAllow', l.w_allow, 'aAllow', l.a_allow) end,
    'store', jsonb_build_object('status', l.store_status, 'note', l.store_note, 'by', l.store_by_name, 'at', l.store_at, 'lateUsed', l.store_late_used),
    'hrbp', jsonb_build_object('status', l.hrbp_status, 'note', l.hrbp_note, 'by', l.hrbp_by_name, 'at', l.hrbp_at))
    from (select 1) one left join public.people p on p.msnv = l.msnv left join public.tickets t on t.id = l.ticket_id $function$;

CREATE OR REPLACE FUNCTION private.att_editors(k text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when k in ('max_hours_month','max_hours_month_hl') then array['admin','manager','hrbp','cb_lead']
    when k in ('att_reach_before_min','att_reach_after_min','att_b2b_gap_min','att_reg_guard_days','att_merge_min','att_min_pair_min','att_store_days','att_over_end_min')
      then array['admin','manager','ta_lead']
    when k in ('pay_threshold','rates','multipliers','cycles') then array['admin','manager','cb_lead']
    when k = 'holidays' then array['admin','manager','cb_lead','hrbp','ta_lead']
    when k = 'machines' then array['admin','ta_lead']
    else array['admin'] end $function$;

CREATE OR REPLACE FUNCTION public.pt_att_admin()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.me(); keys text[] := array['max_hours_month','max_hours_month_hl','att_reach_before_min','att_reach_after_min','att_b2b_gap_min',
  'att_reg_guard_days','att_merge_min','att_min_pair_min','att_store_days','att_over_end_min','pay_threshold'];
begin
  if me.role::text not in ('admin','manager','hrbp','cb_lead','ta_lead') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true, 'role', me.role,
    'settings', (select jsonb_object_agg(k, jsonb_build_object('value', private.num_setting(k, null), 'edit', me.role::text = any(private.att_editors(k)))) from unnest(keys) k),
    'edit', jsonb_build_object('rates', me.role::text = any(private.att_editors('rates')), 'multipliers', me.role::text = any(private.att_editors('multipliers')),
                               'holidays', me.role::text = any(private.att_editors('holidays')), 'cycles', me.role::text = any(private.att_editors('cycles')),
                               'machines', me.role::text = any(private.att_editors('machines'))),
    'rates', case when me.role::text in ('admin','manager','hrbp','cb_lead') then coalesce((
       select jsonb_agg(jsonb_build_object('id', r.id, 'positions', r.positions, 'areas', r.areas, 'rate', r.rate, 'night', r.rate_night, 'hol', r.rate_hol, 'holNight', r.rate_hol_night, 'allow', r.night_allow, 'from', r.valid_from, 'to', r.valid_to,
                                           'note', r.note, 'by', (select display_name from public.profiles where id = r.updated_by), 'at', r.updated_at,
                                           'locked', exists (select 1 from public.att_lines l join public.att_batches b on b.id = l.batch_id
                                                              where l.rate_id = r.id and b.status = 'confirmed'))
                        order by cardinality(r.positions), cardinality(r.areas), r.valid_from nulls first) from public.pay_rates r), '[]') end,
    'multipliers', (select jsonb_object_agg(bucket, factor) from public.hour_multipliers),
    'holidaysFixed', coalesce((select jsonb_agg(jsonb_build_object('md', md, 'name', name, 'active', active) order by md) from public.holidays_fixed), '[]'),
    'holidaysDated', coalesce((select jsonb_agg(jsonb_build_object('d', d, 'name', name) order by d) from public.holidays_dated where d >= private.today() - 400), '[]'),
    'cycles', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'kind', c.kind, 'month', to_char(c.month, 'YYYY-MM'), 'half', c.half,
                                   'msnv', c.msnv, 'storeDeadline', c.store_deadline, 'cbDeadline', c.cb_deadline, 'payDate', c.pay_date, 'note', c.note) order by c.month desc, c.half nulls first)
                         from public.pay_cycles c where c.month >= private.today() - 400), '[]'),
    'positions', (select jsonb_build_array('store','optician','audit','marketing') || coalesce((select jsonb_agg('sp:' || x) from jsonb_array_elements_text(private.setting('sp_positions','[]')) x), '[]')),
    'areas', coalesce((select jsonb_agg(distinct city order by city) from public.stores), '[]'),
    'machines', case when me.role::text in ('admin','ta_lead','manager') then coalesce((
       select jsonb_agg(jsonb_build_object('id', mc.id, 'name', mc.name, 'store', s.name, 'mall', mc.mall_key, 'event', e.name, 'auto', mc.auto, 'lastSeen', mc.last_seen)
                        order by (num_nonnulls(mc.store_id, mc.mall_key, mc.event_id) = 0) desc, mc.name)
         from public.machines mc left join public.stores s on s.id = mc.store_id left join public.events e on e.id = mc.event_id), '[]') end,
    'malls', coalesce((select jsonb_agg(jsonb_build_object('mall', mn, 'stores', st) order by mn) from (
       select min(mall_name) mn, jsonb_agg(name order by name) st from public.stores group by private.mall_key(mall_name)) g), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'machine', machine_name) order by starts_on desc) from public.events), '[]'));
end $function$;

CREATE OR REPLACE FUNCTION public.pt_att_setting_save(k text, v numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.att_require(k);
begin
  if k not in ('max_hours_month','max_hours_month_hl','att_reach_before_min','att_reach_after_min','att_b2b_gap_min','att_reg_guard_days','att_merge_min',
               'att_min_pair_min','att_store_days','att_over_end_min','pay_threshold') then perform private.fail('Mục cài đặt không hợp lệ.'); end if;
  if v is null or v < 0 or (k in ('max_hours_month','max_hours_month_hl') and (v <= 0 or v > 744)) or (k like 'att_%' and v > 1440) then perform private.fail('Giá trị không hợp lệ.'); end if;
  insert into public.settings (key, value) values (k, to_jsonb(v)) on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end $function$;

CREATE OR REPLACE FUNCTION public.pt_pay_rate_save(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.att_require('rates'); rid bigint := nullif(p->>'id','')::bigint;
  pos text[] := coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p->'positions','[]')) x), '{}');
  ar text[] := coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p->'areas','[]')) x), '{}');
  rt int; rn int := nullif(p->>'night','')::int; rh int := nullif(p->>'hol','')::int; rhn int := nullif(p->>'holNight','')::int; al int := coalesce(nullif(p->>'allow','')::int, 0); vf date := nullif(p->>'from','')::date; vt date := nullif(p->>'to','')::date;
begin
  rt := nullif(p->>'rate','')::int;
  if rt is null or rt <= 0 then perform private.fail('Đơn giá phải là số dương.'); end if;
  if num_nonnulls(rn, rh, rhn) not in (0, 3) then perform private.fail('Nhập đủ đơn giá ca đêm, ngày lễ và đêm lễ, hoặc bỏ trống cả ba.'); end if;
  if least(rn, rh, rhn) <= 0 or al < 0 then perform private.fail('Đơn giá phải là số dương.'); end if;
  if vf is not null and vt is not null and vt < vf then perform private.fail('Ngày kết thúc phải sau ngày bắt đầu.'); end if;
  if rid is not null and exists (select 1 from public.att_lines l join public.att_batches b on b.id = l.batch_id where l.rate_id = rid and b.status = 'confirmed') then
    perform private.fail('Đơn giá này đã dùng cho bảng công đã chốt. Vui lòng thêm dòng mới có ngày hiệu lực.'); end if;
  if rid is null then
    insert into public.pay_rates (positions, areas, rate, rate_night, rate_hol, rate_hol_night, night_allow, valid_from, valid_to, note, updated_by) values (pos, ar, rt, rn, rh, rhn, al, vf, vt, coalesce(p->>'note',''), me.id) returning id into rid;
  else
    update public.pay_rates set positions = pos, areas = ar, rate = rt, rate_night = rn, rate_hol = rh, rate_hol_night = rhn, night_allow = al, valid_from = vf, valid_to = vt, note = coalesce(p->>'note',''),
           updated_by = me.id, updated_at = now() where id = rid;
  end if;
  perform private.att_recalc_open();
  return jsonb_build_object('ok', true, 'id', rid);
end $function$;

CREATE OR REPLACE FUNCTION public.pt_holiday_save(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.att_require('holidays'); nm text := btrim(coalesce(p->>'name','')); d0 date := nullif(p->>'d','')::date; d1 date := coalesce(nullif(p->>'to','')::date, nullif(p->>'d','')::date);
begin
  if p->>'kind' = 'fixed' then
    if coalesce((p->>'delete')::boolean, false) then delete from public.holidays_fixed where md = p->>'md';
    else
      if nm = '' or coalesce(p->>'md','') !~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then perform private.fail('Nhập ngày (MM-DD) và tên ngày lễ.'); end if;
      insert into public.holidays_fixed (md, name, active) values (p->>'md', nm, coalesce((p->>'active')::boolean, true))
      on conflict (md) do update set name = excluded.name, active = excluded.active;
    end if;
  elsif p->>'kind' = 'dated' then
    if coalesce((p->>'delete')::boolean, false) then delete from public.holidays_dated where d between d0 and d1;
    else
      if nm = '' or d0 is null then perform private.fail('Nhập ngày và tên ngày lễ.'); end if;
      if d1 < d0 then perform private.fail('Ngày kết thúc phải từ ngày bắt đầu trở đi.'); end if;
      if d1 - d0 > 30 then perform private.fail('Một đợt nghỉ lễ tối đa 31 ngày. Vui lòng kiểm tra lại ngày kết thúc.'); end if;
      insert into public.holidays_dated (d, name) select x::date, nm from generate_series(d0, d1, interval '1 day') x on conflict (d) do update set name = excluded.name;
    end if;
  else perform private.fail('Loại ngày lễ không hợp lệ.'); end if;
  perform private.att_recalc_open();
  return jsonb_build_object('ok', true);
end $function$;

CREATE OR REPLACE FUNCTION public.pt_ta_save(ticket_id bigint, msnv text, add_dates date[], remove_dates date[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_variable
declare
  me public.profiles := private.me(); t public.tickets; pp public.people; d date; sl bigint; clash text;
  added date[] := '{}'; removed date[] := '{}'; fails jsonb := '{}'; today date := private.today();
  cap numeric; h numeric; used numeric;
begin
  select * into t from public.tickets where id = ticket_id for update;
  if t.id is null or t.status <> 'approved' then perform private.fail('Ca này không còn hoặc chưa được duyệt.'); end if;
  if not private.can_assign(t) then
    perform private.fail(format('Ca này thuộc phạm vi của %s. Bạn chỉ xem được.', coalesce(nullif(private.owner_names(t),''), 'TA khác'))); end if;
  select * into pp from public.people where people.msnv = pt_ta_save.msnv and active;
  if pp.msnv is null then perform private.fail('Không tìm thấy nhân viên part-time ' || msnv || '.'); end if;
  perform pg_advisory_xact_lock(hashtext('pt_hours:' || pp.msnv));

  foreach d in array coalesce(remove_dates, '{}') loop
    if exists (select 1 from public.att_lines l join public.att_batches b on b.id = l.batch_id join public.assignments a on a.id = l.assignment_id
                join public.slots s on s.id = a.slot_id
                where s.ticket_id = t.id and s.work_date = d and a.msnv = pp.msnv and a.released_at is null and b.status = 'confirmed') then
      fails := fails || jsonb_build_object(d::text, 'Bảng công đã chốt, không bỏ xếp được'); continue; end if;
    update public.assignments a set released_at = now(), released_by = me.id, release_reason = 'TA bỏ xếp'
      from public.slots s
     where a.slot_id = s.id and s.ticket_id = t.id and s.work_date = d and a.msnv = pp.msnv and a.released_at is null
    returning s.id into sl;
    if sl is not null then
      update public.slots set status = 'open' where id = sl and status = 'filled';
      removed := removed || d; sl := null;
    end if;
  end loop;

  foreach d in array (select coalesce(array_agg(x order by x), '{}') from unnest(coalesce(add_dates, '{}')) x) loop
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
    h := private.slot_planned_conv(t, d);
    used := private.hours_used(pp.msnv, d); cap := private.hours_cap(pp.msnv, d, t.city);
    if used + h > cap then
      fails := fails || jsonb_build_object(d::text, format('Vượt %s giờ quy đổi/tháng: tháng %s đã có %s giờ, ca này %s giờ quy đổi (còn %s giờ)',
        private.hfmt(cap), to_char(d, 'MM/YYYY'), private.hfmt(used), private.hfmt(h), private.hfmt(greatest(cap - used, 0))));
      continue;
    end if;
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
  return jsonb_build_object('ok', true, 'added', to_jsonb(added), 'removed', to_jsonb(removed), 'fails', fails, 'notHeld', '[]'::jsonb,
    'msnv', pp.msnv, 'hours', private.hours_map(pp.msnv, today - 31), 'maxHoursMonth', private.num_setting('max_hours_month', 90), 'incomeOver', private.income_over(pp.msnv, added));
end $function$;

CREATE OR REPLACE FUNCTION public.pt_ta_assign_many(msnv text, items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_variable
declare me public.profiles := private.me(); it jsonb; r jsonb; out jsonb := '[]'; tid bigint; ds date[]; n_add int := 0; n_fail int := 0; code text; got date[] := '{}';
begin
  if me.role not in ('admin','manager','ta_lead','ta') then perform private.fail('Không có quyền xếp người.'); end if;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) = 0 then perform private.fail('Chưa chọn ca nào.'); end if;
  if jsonb_array_length(items) > 60 then perform private.fail('Tối đa 60 yêu cầu trong một lần lưu.'); end if;
  perform pg_advisory_xact_lock(hashtext('pt_hours:' || msnv));
  for it in select * from jsonb_array_elements(items) order by (value->>'ticket')::bigint loop
    tid := (it->>'ticket')::bigint;
    select array_agg(x::date order by x::date) into ds from jsonb_array_elements_text(coalesce(it->'dates', '[]')) x;
    select t.code into code from public.tickets t where t.id = tid;
    begin
      r := public.pt_ta_save(tid, msnv, coalesce(ds, '{}'), '{}');
      out := out || jsonb_build_object('ticket', tid, 'code', code, 'added', r->'added', 'fails', r->'fails');
      got := got || array(select x::date from jsonb_array_elements_text(r->'added') x);
      n_add := n_add + jsonb_array_length(r->'added');
      n_fail := n_fail + (select count(*) from jsonb_object_keys(r->'fails'));
    exception when others then
      out := out || jsonb_build_object('ticket', tid, 'code', code, 'added', '[]'::jsonb, 'error', sqlerrm);
      n_fail := n_fail + coalesce(array_length(ds, 1), 0);
    end;
  end loop;
  return jsonb_build_object('ok', true, 'results', out, 'added', n_add, 'failed', n_fail, 'msnv', msnv, 'incomeOver', private.income_over(msnv, got),
    'hours', private.hours_map(msnv, private.today() - 31), 'maxHoursMonth', coalesce((private.setting('max_hours_month','94'))::numeric, 94));
end $function$;

CREATE OR REPLACE FUNCTION public.pt_ta_candidates()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.me(); from_m date := date_trunc('month', private.today() - 31)::date;
begin
  if me.role::text not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true, 'converted', true,
    'maxHoursMonth', private.num_setting('max_hours_month', 90), 'maxHoursHl', private.num_setting('max_hours_month_hl', 84),
    'candidates', coalesce((
      select jsonb_agg(jsonb_build_object('msnv', msnv, 'name', full_name, 'phone', phone, 'cccd4', cccd_last4, 'area', city, 'region', region) order by full_name)
        from public.people where active and verified), '[]'),
    'hours', coalesce((
      select jsonb_object_agg(msnv, months) from (
        select x.msnv, jsonb_object_agg(mo, h) months from (
          select a.msnv, to_char(s.work_date, 'YYYY-MM') mo,
                 sum(case when l.id is not null and coalesce(l.adj_in, l.scan_in) is not null and coalesce(l.adj_out, l.scan_out) is not null
                          then l.w_conv else coalesce(s.planned_conv, private.shift_hours(t.shift_start, t.shift_end)) end) h
            from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
            left join public.att_lines l on l.assignment_id = a.id and l.kind = 'shift'
           where a.released_at is null and s.work_date >= from_m
           group by 1, 2) x group by 1) y), '{}'));
end $function$;

CREATE OR REPLACE FUNCTION public.pt_ta_person(msnv text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
#variable_conflict use_variable
declare me public.profiles := private.me(); pp public.people; from_d date := private.today() - 31;
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  select * into pp from public.people p where p.msnv = pt_ta_person.msnv;
  if pp.msnv is null then perform private.fail('Không tìm thấy nhân viên part-time ' || msnv || '.'); end if;
  return jsonb_build_object('ok', true, 'msnv', pp.msnv, 'name', pp.full_name, 'active', pp.active and pp.verified,
    'maxHoursMonth', coalesce((private.setting('max_hours_month','94'))::numeric, 94),
    'maxHoursHl', private.num_setting('max_hours_month_hl', 84),
    'hlMonths', coalesce((select jsonb_agg(distinct to_char(s.work_date, 'YYYY-MM')) from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
       where a.msnv = pp.msnv and a.released_at is null and t.city = 'Quảng Ninh' and s.work_date >= date_trunc('month', from_d)::date), '[]'),
    'hours', private.hours_map(pp.msnv, from_d),
    'busy', coalesce((
      select jsonb_agg(jsonb_build_object('ticket', t.id, 'code', t.code, 'date', s.work_date, 'start', private.hhmm(t.shift_start), 'end', private.hhmm(t.shift_end),
                                          'store', private.store_label(t)) order by s.work_date, t.shift_start)
        from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
       where a.msnv = pp.msnv and a.released_at is null and s.work_date >= from_d - 1), '[]'));
end $function$;

CREATE OR REPLACE FUNCTION public.pt_att_people(month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.me(); m date := to_date(month, 'YYYY-MM'); pay boolean := private.pay_viewer();
  cap numeric := private.num_setting('max_hours_month', 90); thr numeric := private.pay_cap(to_date(month, 'YYYY-MM'));
  p1 boolean; p2 boolean; amber boolean;
begin
  if me.role::text not in ('admin','manager','hrbp','cb_lead','cb','ta_lead') then perform private.fail('Không có quyền xem tổng hợp theo người.'); end if;
  p1 := exists (select 1 from public.scan_uploads where scan_uploads.month = m and half = 1 and status = 'ready');
  p2 := exists (select 1 from public.scan_uploads where scan_uploads.month = m and half = 2 and status = 'ready');
  amber := p1 and not p2;                      -- amber = forecast, only after the 1–15 import
  return jsonb_build_object('ok', true, 'month', to_char(m, 'YYYY-MM'), 'cap', cap, 'threshold', thr, 'pay', pay,
    'forecast', amber, 'imported', jsonb_build_object('p1', p1, 'p2', p2),
    'people', coalesce((
      with sl as (   -- every active assigned shift of the month, with its line if imported
        select a.msnv, s.work_date, s.planned_conv, l.id lid, l.w_conv, l.w_pay,
               (l.id is not null and coalesce(l.adj_in, l.scan_in) is not null and coalesce(l.adj_out, l.scan_out) is not null) done,
               (select (private.att_hours(lower(x), upper(x), private.rate_group(t), t.city)).pay from private.shift_range(s.work_date, t.shift_start, t.shift_end) x) planned_pay
          from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
          left join public.att_lines l on l.assignment_id = a.id and l.kind = 'shift'
          left join public.att_batches b on b.id = l.batch_id
         where a.released_at is null and s.status = 'filled' and t.status = 'approved'
           and s.work_date >= m and s.work_date < (m + interval '1 month')::date
           and (me.role::text <> 'cb' or b.status = 'confirmed')),
      ln as (        -- every line of the month (shifts + scans without shift)
        select l.* from public.att_lines l join public.att_batches b on b.id = l.batch_id
         where b.month = m and (me.role::text <> 'cb' or b.status = 'confirmed')),
      per as (
        select x.msnv,
               (select coalesce(sum(w_reg_day),0) from ln where ln.msnv = x.msnv) rd, (select coalesce(sum(w_reg_night),0) from ln where ln.msnv = x.msnv) rn,
               (select coalesce(sum(w_hol_day),0) from ln where ln.msnv = x.msnv) hd, (select coalesce(sum(w_hol_night),0) from ln where ln.msnv = x.msnv) hn,
               (select coalesce(sum(w_conv),0) from ln where ln.msnv = x.msnv) conv, (select coalesce(sum(w_pay),0) from ln where ln.msnv = x.msnv) money,
               (select coalesce(sum(case when done then w_conv else planned_conv end),0) from sl where sl.msnv = x.msnv)
                 + (select coalesce(sum(w_conv),0) from ln where ln.msnv = x.msnv and ln.kind <> 'shift') proj,
               (select coalesce(sum(case when done then w_pay else planned_pay end),0) from sl where sl.msnv = x.msnv)
                 + (select coalesce(sum(w_pay),0) from ln where ln.msnv = x.msnv and ln.kind <> 'shift') proj_pay,
               (select count(*) from sl where sl.msnv = x.msnv) shifts,
               (select count(*) from ln where ln.msnv = x.msnv and private.att_is_issue(ln)) issues
          from (select msnv from sl union select msnv from ln) x)
      select jsonb_agg(jsonb_build_object('msnv', per.msnv, 'name', coalesce(pp.full_name, '(chưa có trong danh sách)'), 'city', pp.city,
               'rd', per.rd, 'rn', per.rn, 'hd', per.hd, 'hn', per.hn, 'conv', per.conv, 'projected', per.proj, 'shifts', per.shifts, 'issues', per.issues,
               'pay', case when pay then per.money end, 'projectedPay', case when pay then per.proj_pay end,
               'cap', hc.c, 'overHours', per.proj > hc.c, 'overIncome', thr > 0 and per.proj_pay > thr,
               'level', case when per.proj > hc.c or (thr > 0 and per.proj_pay > thr) then 'red'
                             when amber and (per.proj >= 0.8 * hc.c or (thr > 0 and per.proj_pay >= 0.8 * thr)) then 'amber' end)
             order by per.proj desc, per.msnv)
        from per cross join lateral (select private.hours_cap(per.msnv, m) c) hc left join public.people pp on pp.msnv = per.msnv), '[]'));
end $function$;

CREATE OR REPLACE FUNCTION public.pt_att_preview(batch bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles := private.me(); b public.att_batches; r record; thr numeric;
begin
  select * into b from public.att_batches where id = batch;
  if b.id is null or me.role::text not in ('admin','manager','hrbp') then perform private.fail('Không có quyền.'); end if;
  thr := private.pay_cap(b.month);
  select count(*) n, coalesce(sum(l.w_conv - coalesce(mh.conv, 0)), 0) hrs, coalesce(sum(l.w_pay - coalesce(mh.pay, 0)), 0) money
    into r
    from public.att_lines l
    left join lateral private.att_hours(case when l.in_src = 'scan' then greatest(l.scan_in, coalesce(l.std_start, l.scan_in)) end,
                                        case when l.out_src = 'scan' then least(l.scan_out, coalesce(l.std_end, l.scan_out)) end,
                                        l.rate_group, l.area) mh on true
   where l.batch_id = b.id and l.hrbp_status = 'pending'
     and (l.adj_in is not null or l.adj_out is not null or l.override_actual or l.in_src in ('b2b','reg') or l.out_src = 'b2b');
  return jsonb_build_object('ok', true, 'adjusted', r.n, 'extraHours', r.hrs, 'extraPay', r.money,
    'disputed', (select count(*) from public.att_lines where batch_id = b.id and store_status = 'disputed'),
    'noAnswer', (select count(*) from public.att_lines where batch_id = b.id and store_status = 'no_answer'),
    'overCap', (select count(*) from (select distinct msnv from public.att_lines where batch_id = b.id) x where private.hours_used(x.msnv, b.month) > private.hours_cap(x.msnv, b.month)),
    'overThreshold', case when thr > 0 then (select count(*) from (select distinct msnv from public.att_lines where batch_id = b.id) x
                         where (select coalesce(sum(w_pay), 0) from public.att_lines l2 join public.att_batches b2 on b2.id = l2.batch_id
                                 where l2.msnv = x.msnv and b2.month = b.month) > thr) end);
end $function$;

CREATE OR REPLACE FUNCTION public.pt_att_export_data(uid uuid, cycle bigint, version text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare me public.profiles; c public.pay_cycles; w boolean := version <> 'actual';
begin
  select * into me from public.profiles where id = uid and active;
  if me.id is null or me.role::text not in ('admin','manager','hrbp','cb_lead','cb') then perform private.fail('Không có quyền tải bảng lương.'); end if;
  select * into c from public.pay_cycles where id = cycle;
  if c.id is null then perform private.fail('Không tìm thấy kỳ lương.'); end if;
  insert into public.att_exports (cycle_id, version, by_id, by_name) values (c.id, case when w then 'within' else 'actual' end, me.id, me.display_name);
  return (
    with ln as (
      select l.*, b.half bhalf, b.label place from public.att_lines l join public.att_batches b on b.id = l.batch_id
       where b.month = c.month and b.half = any(private.cycle_halves(c)) and b.status = 'confirmed'
         and (c.msnv is null or l.msnv = any(c.msnv))),
    early as (    -- in a normal month, half-1 lines already paid in an early cycle
      select l.msnv, sum(case when w then l.w_pay else l.a_pay end) paid
        from public.pay_cycles e join public.att_lines l on l.msnv = any(e.msnv) join public.att_batches b on b.id = l.batch_id
       where c.kind = 'normal' and e.kind = 'early' and e.month = c.month and b.month = e.month and b.half = e.half and b.status = 'confirmed'
       group by 1),
    v as (select msnv, place, case when w then w_reg_day else a_reg_day end rd, case when w then w_reg_night else a_reg_night end rn,
                 case when w then w_hol_day else a_hol_day end hd, case when w then w_hol_night else a_hol_night end hn,
                 case when w then w_conv else a_conv end conv, case when w then w_pay else a_pay end pay, case when w then w_allow else a_allow end allow, bhalf from ln)
    select jsonb_build_object('ok', true, 'cycle', jsonb_build_object('code', c.code, 'kind', c.kind, 'payDate', c.pay_date, 'month', to_char(c.month, 'YYYY-MM')),
      'version', case when w then 'within' else 'actual' end,
      'people', coalesce((select jsonb_agg(jsonb_build_object('msnv', x.msnv, 'name', p.full_name, 'rd', x.rd, 'rn', x.rn, 'hd', x.hd, 'hn', x.hn,
                    'total', x.rd + x.rn + x.hd + x.hn, 'conv', x.conv, 'allow', x.allow, 'pay', x.pay, 'paidEarly', coalesce(e.paid, 0)) order by x.msnv)
          from (select msnv, sum(rd) rd, sum(rn) rn, sum(hd) hd, sum(hn) hn, sum(conv) conv, sum(allow) allow,
                       coalesce(sum(pay) filter (where not (bhalf = 1 and exists (select 1 from early where early.msnv = v.msnv))), 0) pay
                  from v group by msnv) x
          left join public.people p on p.msnv = x.msnv left join early e on e.msnv = x.msnv), '[]'),
      'stores', coalesce((select jsonb_agg(jsonb_build_object('msnv', y.msnv, 'name', p.full_name, 'place', y.place, 'rd', y.rd, 'rn', y.rn, 'hd', y.hd, 'hn', y.hn,
                    'total', y.rd + y.rn + y.hd + y.hn, 'conv', y.conv, 'allow', y.allow, 'pay', y.pay) order by y.place, y.msnv)
          from (select msnv, place, sum(rd) rd, sum(rn) rn, sum(hd) hd, sum(hn) hn, sum(conv) conv, sum(allow) allow, sum(pay) pay from v group by 1, 2) y
          left join public.people p on p.msnv = y.msnv), '[]'),
      'exportId', (select max(id) from public.att_exports where cycle_id = c.id)));
end $function$;

CREATE OR REPLACE FUNCTION private.create_ticket(req profiles, p jsonb, mode text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    grp_brands := private.mkt_group(req)->3;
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

  if ttype = 'store' and btrim(coalesce(p->>'position','')) = 'Optician' then
    if not (coalesce(private.setting('optician_brands'), '[]'::jsonb) ? st.brand_code) then perform private.fail('Vị trí Optician chỉ dành cho cửa hàng OWNDAYS.'); end if;
    sp_pos := 'Optician';
  end if;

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
end $function$;

CREATE OR REPLACE FUNCTION public.pt_meta()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    'positions', coalesce(private.setting('positions'), '{}'), 'opticianBrands', coalesce(private.setting('optician_brands'), '[]'),
    'depts', coalesce(private.setting('depts'), '[]'),
    'role', me.role, 'kind', me.requester_kind);
end $function$;

revoke all on function private.att_hours(timestamp, timestamp, text, text), private.hours_cap(text, date, text), private.pay_cap(date), private.income_over(text, date[]) from public;
do $$ begin perform private.att_recalc_open(); end $$;
