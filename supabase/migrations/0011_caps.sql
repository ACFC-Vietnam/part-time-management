-- Caps (17/12/2026), both editable in Admin ▸ Cài đặt:
--   max_days_per_ticket (15): days in one request, for requesters and HRBP Nhập bù
--   max_hours_month     (94): hours one part-timer may be assigned per calendar month, across all tickets
-- Safe to re-run. If 0002_logic.sql is re-run, re-run 0010 and this file afterwards.

insert into public.settings (key, value) values ('max_days_per_ticket', '15'), ('max_hours_month', '94') on conflict (key) do nothing;

-- ---------------------------------------------------------------- helpers
-- Length of a shift in hours (overnight shifts end the next day).
create or replace function private.shift_hours(s time, e time) returns numeric
language sql immutable set search_path = '' as $$
  select (extract(epoch from (case when e <= s then e - s + interval '24 hours' else e - s end)) / 3600)::numeric $$;

create or replace function private.hfmt(n numeric) returns text
language sql immutable set search_path = '' as $$ select trim_scale(round(n, 1))::text $$;

-- Hours a person is assigned in the month of d (active assignments on every ticket).
create or replace function private.hours_used(m text, d date) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(private.shift_hours(t.shift_start, t.shift_end)), 0)
    from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
   where a.msnv = m and a.released_at is null
     and s.work_date >= date_trunc('month', d)::date and s.work_date < (date_trunc('month', d) + interval '1 month')::date $$;

-- {"YYYY-MM": hours} for one person from a month on.
create or replace function private.hours_map(m text, from_d date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(mo, h), '{}') from (
    select to_char(s.work_date, 'YYYY-MM') mo, sum(private.shift_hours(t.shift_start, t.shift_end)) h
      from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
     where a.msnv = m and a.released_at is null and s.work_date >= date_trunc('month', from_d)::date
     group by 1) x $$;

create or replace function private.check_days_cap(p jsonb) returns void
language plpgsql stable security definer set search_path = '' as $$
declare cap int := coalesce((private.setting('max_days_per_ticket','15'))::int, 15); n int;
begin
  if jsonb_typeof(p->'days') <> 'object' then return; end if;
  select count(*) into n from jsonb_each_text(p->'days') where value ~ '^\d+$' and value::int > 0;
  if n > cap then
    perform private.fail(format('Tối đa %s ngày cho một yêu cầu (đang chọn %s ngày). Cần thêm ngày? Vui lòng gửi thêm một yêu cầu khác.', cap, n));
  end if;
end $$;

-- ---------------------------------------------------------------- requests: day cap
create or replace function public.pt_submit(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role <> 'requester' then perform private.fail('Chỉ tài khoản yêu cầu (Cửa hàng / Audit / Bộ phận) mới tạo yêu cầu.'); end if;
  perform private.check_days_cap(p);
  return private.create_ticket(me, p, 'request');
end $$;

create or replace function public.pt_hr_backdate(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); req public.profiles;
begin
  if me.role not in ('hrbp','admin') then perform private.fail('Chỉ HRBP mới nhập bù yêu cầu.'); end if;
  select * into req from public.profiles where role = 'requester' and active
     and (username = lower(p->>'requester') or (requester_kind = 'store' and store_id = (select id from public.stores where name = p->>'store')))
   order by (username = lower(p->>'requester')) desc limit 1;
  if req.id is null then perform private.fail('Không tìm thấy tài khoản yêu cầu.'); end if;
  perform private.check_days_cap(p);
  return private.create_ticket(req, p, 'backdate');
end $$;

-- ---------------------------------------------------------------- meta (0002) + the two caps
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
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'from', starts_on, 'to', ends_on, 'position', position) order by starts_on)
                          from public.events where enabled and ends_on >= today), '[]'),
    'positions', coalesce(private.setting('positions'), '{}'),
    'depts', coalesce(private.setting('depts'), '[]'),
    'role', me.role, 'kind', me.requester_kind);
end $$;

-- ---------------------------------------------------------------- TA: candidates with hours used per month
create or replace function public.pt_ta_candidates() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); from_m date := date_trunc('month', private.today() - 31)::date;
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true,
    'maxHoursMonth', coalesce((private.setting('max_hours_month','94'))::numeric, 94),
    'candidates', coalesce((
      select jsonb_agg(jsonb_build_object('msnv', msnv, 'name', full_name, 'phone', phone, 'cccd4', cccd_last4, 'area', city, 'region', region) order by full_name)
        from public.people where active and verified), '[]'),
    'hours', coalesce((
      select jsonb_object_agg(msnv, months) from (
        select a.msnv, jsonb_object_agg(mo, h) months from (
          select a.msnv, to_char(s.work_date, 'YYYY-MM') mo, sum(private.shift_hours(t.shift_start, t.shift_end)) h
            from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
           where a.released_at is null and s.work_date >= from_m
           group by 1, 2) a group by 1) x), '{}'));
end $$;

-- ---------------------------------------------------------------- TA: assign / release (0002) + monthly hours cap
create or replace function public.pt_ta_save(ticket_id bigint, msnv text, add_dates date[], remove_dates date[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  me public.profiles := private.me(); t public.tickets; pp public.people; d date; sl bigint; clash text;
  added date[] := '{}'; removed date[] := '{}'; fails jsonb := '{}'; today date := private.today();
  cap numeric := coalesce((private.setting('max_hours_month','94'))::numeric, 94); h numeric; used numeric;
begin
  select * into t from public.tickets where id = ticket_id for update;
  if t.id is null or t.status <> 'approved' then perform private.fail('Ca này không còn hoặc chưa được duyệt.'); end if;
  if not private.can_assign(t) then
    perform private.fail(format('Ca này thuộc phạm vi của %s. Bạn chỉ xem được.', coalesce(nullif(private.owner_names(t),''), 'TA khác'))); end if;
  select * into pp from public.people where people.msnv = pt_ta_save.msnv and active;
  if pp.msnv is null then perform private.fail('Không tìm thấy nhân viên part-time ' || msnv || '.'); end if;
  -- one person at a time, so two TAs can't both use the last hours of the month
  perform pg_advisory_xact_lock(hashtext('pt_hours:' || pp.msnv));
  h := private.shift_hours(t.shift_start, t.shift_end);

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
    used := private.hours_used(pp.msnv, d);
    if used + h > cap then
      fails := fails || jsonb_build_object(d::text, format('Vượt %s giờ/tháng: tháng %s đã xếp %s giờ, ca này %s giờ (còn %s giờ)',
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
    'msnv', pp.msnv, 'hours', private.hours_map(pp.msnv, today - 31), 'maxHoursMonth', cap);
end $$;

-- ---------------------------------------------------------------- Admin settings: numeric caps must be positive numbers
create or replace function public.pt_admin_setting_save(k text, v jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin();
begin
  if k in ('urgent_days','max_headcount','max_audit_stores','horizon_days','max_days_per_ticket')
     and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric <> floor((v #>> '{}')::numeric) or (v #>> '{}')::numeric < (case when k = 'urgent_days' then 0 else 1 end)) then
    perform private.fail(format('%s phải là số nguyên dương.', k)); end if;
  if k = 'max_hours_month' and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric <= 0 or (v #>> '{}')::numeric > 744) then
    perform private.fail('max_hours_month phải là số giờ lớn hơn 0 (tối đa 744).'); end if;
  insert into public.settings (key, value) values (k, v) on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.pt_submit(jsonb), public.pt_hr_backdate(jsonb), public.pt_meta(), public.pt_ta_candidates(),
  public.pt_ta_save(bigint, text, date[], date[]), public.pt_admin_setting_save(text, jsonb) from public, anon;
grant execute on function public.pt_submit(jsonb), public.pt_hr_backdate(jsonb), public.pt_meta(), public.pt_ta_candidates(),
  public.pt_ta_save(bigint, text, date[], date[]), public.pt_admin_setting_save(text, jsonb) to authenticated;
revoke all on schema private from public, anon, authenticated;
