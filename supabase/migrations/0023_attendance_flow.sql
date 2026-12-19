-- 0023: Phase 2 flow, views, Admin and the converted monthly cap (decisions § O). Needs 0022. Safe to re-run.
-- Flow for EVERY line: TA adjusts → Store verifies (2 days; until the cycle's store deadline) → TA finalises → HRBP confirms.
-- Replaces private.hours_used / hours_map (0011), pt_ta_candidates (0011) and pt_ta_save (0011): the monthly cap now counts
-- PROJECTED CONVERTED hours (official hours for imported shifts, planned converted hours for the rest).

-- ================================================================ planned converted hours on each slot (cheap cap checks)
alter table public.slots add column if not exists planned_conv numeric;

create or replace function private.slot_conv_trg() returns trigger
language plpgsql security definer set search_path = '' as $$
declare t public.tickets;
begin
  select * into t from public.tickets where id = new.ticket_id;
  new.planned_conv := private.slot_planned_conv(t, new.work_date);
  return new;
end $$;
drop trigger if exists slots_planned_conv on public.slots;
create trigger slots_planned_conv before insert or update of work_date, ticket_id on public.slots
  for each row execute function private.slot_conv_trg();

-- after a holiday / multiplier / rate change: refresh open slots and every line not yet confirmed
create or replace function private.att_recalc_open() returns int
language plpgsql security definer set search_path = '' as $$
declare n int := 0; lid bigint;
begin
  update public.slots s set planned_conv = private.slot_planned_conv(t, s.work_date)
    from public.tickets t where t.id = s.ticket_id and s.work_date >= private.today() - 62;
  for lid in select l.id from public.att_lines l join public.att_batches b on b.id = l.batch_id where b.status <> 'confirmed' loop
    perform private.att_calc(lid); n := n + 1;
  end loop;
  return n;
end $$;

do $$ begin
  update public.slots s set planned_conv = private.slot_planned_conv(t, s.work_date)
    from public.tickets t where t.id = s.ticket_id and s.planned_conv is null and s.work_date >= current_date - 62;
end $$;

-- ================================================================ monthly cap: projected converted hours
-- An imported shift with both In and Out counts its official converted hours; anything else its planned converted hours.
create or replace function private.hours_used(m text, d date) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(case when l.id is not null and coalesce(l.adj_in, l.scan_in) is not null and coalesce(l.adj_out, l.scan_out) is not null
                           then l.w_conv else coalesce(s.planned_conv, private.shift_hours(t.shift_start, t.shift_end)) end), 0)
    from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
    left join public.att_lines l on l.assignment_id = a.id and l.kind = 'shift'
   where a.msnv = m and a.released_at is null
     and s.work_date >= date_trunc('month', d)::date and s.work_date < (date_trunc('month', d) + interval '1 month')::date $$;

create or replace function private.hours_map(m text, from_d date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_object_agg(mo, h), '{}') from (
    select to_char(s.work_date, 'YYYY-MM') mo,
           sum(case when l.id is not null and coalesce(l.adj_in, l.scan_in) is not null and coalesce(l.adj_out, l.scan_out) is not null
                    then l.w_conv else coalesce(s.planned_conv, private.shift_hours(t.shift_start, t.shift_end)) end) h
      from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
      left join public.att_lines l on l.assignment_id = a.id and l.kind = 'shift'
     where a.msnv = m and a.released_at is null and s.work_date >= date_trunc('month', from_d)::date
     group by 1) x $$;

create or replace function public.pt_ta_candidates() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); from_m date := date_trunc('month', private.today() - 31)::date;
begin
  if me.role::text not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true, 'converted', true,
    'maxHoursMonth', private.num_setting('max_hours_month', 90),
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
end $$;

-- 0011's pt_ta_save with the converted cap (the new shift counts its planned converted hours).
create or replace function public.pt_ta_save(ticket_id bigint, msnv text, add_dates date[], remove_dates date[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare
  me public.profiles := private.me(); t public.tickets; pp public.people; d date; sl bigint; clash text;
  added date[] := '{}'; removed date[] := '{}'; fails jsonb := '{}'; today date := private.today();
  cap numeric := private.num_setting('max_hours_month', 90); h numeric; used numeric;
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
    used := private.hours_used(pp.msnv, d);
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
    'msnv', pp.msnv, 'hours', private.hours_map(pp.msnv, today - 31), 'maxHoursMonth', cap);
end $$;

-- ================================================================ who may do what
create or replace function private.att_ta_covers(b public.att_batches, uid uuid, assign boolean) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.responsibilities r
     where r.ta_id in (select x from private.assign_scope(uid) x where assign union select y from private.view_scope(uid) y where not assign)
       and (exists (select 1 from public.att_lines l join public.tickets t on t.id = l.ticket_id where l.batch_id = b.id and private.covers(r, t))
         or exists (select 1 from public.stores s where s.id = b.store_id and r.ticket_type = 'store'
                     and (r.brand_code = '*' or r.brand_code = s.brand_code) and (r.region = '*' or r.region = s.region)))) $$;

create or replace function private.att_can_see(b public.att_batches) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = (select auth.uid()) and active;
  if me.id is null then return false; end if;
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
end $$;

create or replace function private.att_can_edit(b public.att_batches) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = (select auth.uid()) and active;
  if me.id is null then return false; end if;
  if me.role = 'admin' then return true; end if;
  if me.role::text = 'ta_lead' and b.unit_key like 'X:%' then return true; end if;
  return me.role::text in ('ta_lead','ta') and private.att_ta_covers(b, me.id, true);
end $$;

-- the people who verify a batch (store accounts / audit requester / Project Team of the project)
create or replace function private.att_verifiers(b public.att_batches) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct p.id), '{}') from public.profiles p
   where p.active and p.role = 'requester'
     and ((p.requester_kind = 'store' and p.store_id = b.store_id) or p.id = b.requester_id
       or (p.requester_kind::text = 'project' and exists (select 1 from public.tickets t where t.event_id = b.event_id and t.requester_id = p.id))) $$;

create or replace function private.att_tas(b public.att_batches) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct x), '{}') from (
    select unnest(private.ticket_tas(l.ticket_id)) x from public.att_lines l where l.batch_id = b.id and l.ticket_id is not null
    union select r.ta_id from public.responsibilities r join public.stores s on s.id = b.store_id
     where r.ticket_type = 'store' and (r.brand_code = '*' or r.brand_code = s.brand_code) and (r.region = '*' or r.region = s.region)
    union select id from public.profiles where active and role = 'ta_lead' and b.unit_key like 'X:%') z $$;

-- the pay cycle a batch belongs to (a split half, else the month) and its store deadline
create or replace function private.att_cycle(m date, h smallint) returns public.pay_cycles
language sql stable security definer set search_path = '' as $$
  select * from public.pay_cycles c where c.month = m and ((c.kind = 'split' and c.half = h) or c.kind = 'normal')
   order by (c.kind = 'split') desc limit 1 $$;

create or replace function private.att_deadline(b public.att_batches) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select (c.store_deadline at time zone 'Asia/Ho_Chi_Minh') from private.att_cycle(b.month, b.half) c $$;

create or replace function private.pay_viewer() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and active and role::text in ('admin','manager','hrbp','cb_lead','cb')) $$;

-- ================================================================ JSON
create or replace function private.att_ts(x timestamp) returns text
language sql immutable set search_path = '' as $$ select to_char(x, 'YYYY-MM-DD"T"HH24:MI') $$;

create or replace function private.att_line_json(l public.att_lines, pay boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', l.id, 'kind', l.kind, 'msnv', l.msnv, 'name', coalesce(p.full_name, '(chưa có trong danh sách)'),
    'date', l.work_date, 'stdStart', private.att_ts(l.std_start), 'stdEnd', private.att_ts(l.std_end),
    'ticket', l.ticket_id, 'code', t.code, 'place', case when t.id is not null then private.store_label(t) end,
    'scanIn', private.att_ts(l.scan_in), 'scanOut', private.att_ts(l.scan_out), 'inSrc', l.in_src, 'outSrc', l.out_src,
    'extra', (select coalesce(jsonb_agg(private.att_ts(x) order by x), '[]') from unnest(l.extra_scans) x),
    'outside', (select coalesce(jsonb_agg(private.att_ts(x) order by x), '[]') from unnest(l.outside_scans) x),
    'flags', to_jsonb(l.flags), 'b2b', l.b2b_state,
    'adjIn', private.att_ts(l.adj_in), 'adjOut', private.att_ts(l.adj_out), 'adjReason', l.adj_reason, 'adjBy', l.adj_by_name, 'adjAt', l.adj_at,
    'override', l.override_actual,
    'w', jsonb_build_object('rd', l.w_reg_day, 'rn', l.w_reg_night, 'hd', l.w_hol_day, 'hn', l.w_hol_night, 'conv', l.w_conv),
    'a', jsonb_build_object('rd', l.a_reg_day, 'rn', l.a_reg_night, 'hd', l.a_hol_day, 'hn', l.a_hol_night, 'conv', l.a_conv),
    'planned', l.planned_conv,
    'pay', case when pay then jsonb_build_object('w', l.w_pay, 'a', l.a_pay, 'rate', l.rate) end,
    'store', jsonb_build_object('status', l.store_status, 'note', l.store_note, 'by', l.store_by_name, 'at', l.store_at, 'lateUsed', l.store_late_used),
    'hrbp', jsonb_build_object('status', l.hrbp_status, 'note', l.hrbp_note, 'by', l.hrbp_by_name, 'at', l.hrbp_at))
    from (select 1) one left join public.people p on p.msnv = l.msnv left join public.tickets t on t.id = l.ticket_id $$;

-- lines that need someone to look (TA before sending)
create or replace function private.att_is_issue(l public.att_lines) returns boolean
language sql immutable set search_path = '' as $$
  select l.flags && array['no_scan','missing_in','missing_out','wrong_location','over_end','no_shift','unknown_person','registration']
      or l.b2b_state = 'pending' or l.store_status = 'disputed' or l.hrbp_status = 'rejected' $$;

create or replace function private.att_batch_json(b public.att_batches) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', b.id, 'month', to_char(b.month, 'YYYY-MM'), 'half', b.half, 'period', private.att_period_label(b.month, b.half),
    'label', b.label, 'unit', b.unit_key, 'status', b.status,
    'overdue', b.status = 'with_store' and b.due_at < now(),
    'dueAt', b.due_at, 'deadline', private.att_deadline(b), 'sentAt', b.sent_at, 'sentBy', b.sent_by_name,
    'storeAt', b.store_at, 'storeBy', b.store_by_name, 'submittedAt', b.submitted_at, 'submittedBy', b.submitted_by_name,
    'decidedAt', b.decided_at, 'decidedBy', b.decided_by_name, 'reopenReason', b.reopen_reason,
    'lines', (select count(*) from public.att_lines l where l.batch_id = b.id),
    'issues', (select count(*) from public.att_lines l where l.batch_id = b.id and private.att_is_issue(l)),
    'b2bPending', (select count(*) from public.att_lines l where l.batch_id = b.id and l.b2b_state = 'pending'),
    'adjusted', (select count(*) from public.att_lines l where l.batch_id = b.id and (l.adj_in is not null or l.adj_out is not null or l.override_actual)),
    'disputed', (select count(*) from public.att_lines l where l.batch_id = b.id and l.store_status = 'disputed'),
    'rejected', (select count(*) from public.att_lines l where l.batch_id = b.id and l.hrbp_status = 'rejected'),
    'conv', (select coalesce(sum(w_conv), 0) from public.att_lines l where l.batch_id = b.id),
    'people', (select count(distinct msnv) from public.att_lines l where l.batch_id = b.id)) $$;

-- ================================================================ read
create or replace function public.pt_att_periods() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  return jsonb_build_object('ok', true, 'role', me.role, 'pay', private.pay_viewer(),
    'canUpload', me.role::text in ('admin','ta_lead'),
    'periods', coalesce((
      select jsonb_agg(x order by x->>'month' desc, x->>'half' desc) from (
        select jsonb_build_object('month', to_char(p.month, 'YYYY-MM'), 'half', p.half, 'label', private.att_period_label(p.month, p.half),
          'upload', (select jsonb_build_object('id', u.id, 'file', u.file_name, 'rows', u.rows_in, 'bad', u.rows_bad, 'people', u.people,
                       'unknown', jsonb_array_length(u.unknown_codes), 'by', u.uploaded_by_name, 'at', u.uploaded_at, 'message', u.message)
                       from public.scan_uploads u where u.month = p.month and u.half = p.half and u.status = 'ready' order by u.id desc limit 1),
          'cycle', (select jsonb_build_object('code', c.code, 'kind', c.kind, 'storeDeadline', c.store_deadline, 'cbDeadline', c.cb_deadline, 'payDate', c.pay_date)
                      from private.att_cycle(p.month, p.half) c),
          'batches', (select jsonb_object_agg(status, n) from (select b.status, count(*) n from public.att_batches b
                        where b.month = p.month and b.half = p.half and private.att_can_see(b) group by 1) s)) x
          from (select distinct month, half from public.att_batches union select distinct month, half from public.scan_uploads where status = 'ready') p) q), '[]'));
end $$;

create or replace function public.pt_att_batches(month text, half int) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); m date := to_date(month, 'YYYY-MM');
begin
  return jsonb_build_object('ok', true, 'batches', coalesce((
    select jsonb_agg(private.att_batch_json(b) || jsonb_build_object('canEdit', private.att_can_edit(b)) order by b.label)
      from public.att_batches b where b.month = m and b.half = pt_att_batches.half and private.att_can_see(b)), '[]'));
end $$;

create or replace function public.pt_att_batch(batch bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; pay boolean := private.pay_viewer(); dl timestamptz;
begin
  select * into b from public.att_batches where id = batch;
  if b.id is null or not private.att_can_see(b) then perform private.fail('Không tìm thấy bảng công hoặc bạn không có quyền xem.'); end if;
  dl := private.att_deadline(b);
  return jsonb_build_object('ok', true, 'batch', private.att_batch_json(b), 'pay', pay,
    'can', jsonb_build_object(
      'edit', private.att_can_edit(b) and b.status in ('draft','returned'),
      'send', private.att_can_edit(b) and b.status in ('draft','returned'),
      'submit', private.att_can_edit(b) and (b.status in ('store_done','returned') or (b.status = 'with_store' and b.due_at < now())),
      'verify', me.role = 'requester' and b.status in ('with_store','store_done','submitted') and now() < dl,
      'late', me.role = 'requester' and b.status in ('confirmed','returned') and now() < dl,
      'decide', me.role::text in ('admin','manager','hrbp') and b.status = 'submitted',
      'reopen', me.role::text in ('admin','manager','hrbp') and b.status in ('submitted','returned','confirmed')),
    'lines', coalesce((select jsonb_agg(private.att_line_json(l, pay) order by private.att_is_issue(l) desc, l.work_date, l.std_start nulls last, l.msnv)
                         from public.att_lines l where l.batch_id = b.id), '[]'));
end $$;

-- ================================================================ TA: adjust one line
-- p = {line, in: "YYYY-MM-DDTHH:MI" | null, out, reason, override: bool, clear: bool, b2b: "confirm" | "split"}
create or replace function public.pt_att_line_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); l public.att_lines; b public.att_batches; ni timestamp; no_ timestamp; rsn text := btrim(coalesce(p->>'reason',''));
begin
  select * into l from public.att_lines where id = (p->>'line')::bigint for update;
  select * into b from public.att_batches where id = l.batch_id;
  if l.id is null or not private.att_can_edit(b) then perform private.fail('Bạn không có quyền chỉnh dòng này.'); end if;
  if b.status not in ('draft','returned') then perform private.fail('Bảng công đang ở bước khác, chưa chỉnh được.'); end if;

  if p->>'b2b' = 'confirm' then
    update public.att_lines set b2b_state = 'confirmed' where id = l.id and b2b_state is not null;
  elsif p->>'b2b' = 'split' then
    update public.att_lines set b2b_state = 'split',
      scan_in = case when in_src = 'b2b' then null else scan_in end, in_src = case when in_src = 'b2b' then null else in_src end,
      scan_out = case when out_src = 'b2b' then null else scan_out end, out_src = case when out_src = 'b2b' then null else out_src end
     where id = l.id and b2b_state is not null;
  elsif coalesce((p->>'clear')::boolean, false) then
    update public.att_lines set adj_in = null, adj_out = null, adj_reason = null, adj_by_name = null, adj_at = null, override_actual = false,
           hrbp_status = case when hrbp_status = 'rejected' then 'pending' else hrbp_status end where id = l.id;
  else
    begin
      ni := nullif(p->>'in','')::timestamp; no_ := nullif(p->>'out','')::timestamp;
    exception when others then perform private.fail('Giờ không hợp lệ.'); end;
    if rsn = '' then perform private.fail('Vui lòng nhập lý do điều chỉnh.'); end if;
    if ni is not null and no_ is not null and no_ <= ni then perform private.fail('Giờ ra phải sau giờ vào.'); end if;
    if (ni is not null and abs(extract(epoch from ni - l.work_date::timestamp)) > 2 * 86400)
       or (no_ is not null and abs(extract(epoch from no_ - l.work_date::timestamp)) > 2 * 86400) then
      perform private.fail('Giờ điều chỉnh phải nằm quanh ngày làm việc.'); end if;
    update public.att_lines set adj_in = ni, adj_out = no_, adj_reason = left(rsn, 300), adj_by_name = me.display_name, adj_at = now(),
           override_actual = coalesce((p->>'override')::boolean, false),
           hrbp_status = case when hrbp_status = 'rejected' then 'pending' else hrbp_status end
     where id = l.id;
  end if;
  perform private.att_calc(l.id);
  select * into l from public.att_lines where id = l.id;
  return jsonb_build_object('ok', true, 'line', private.att_line_json(l, private.pay_viewer()));
end $$;

-- ================================================================ TA → Store
create or replace function public.pt_att_send(batch bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; n int; days numeric := private.num_setting('att_store_days', 2);
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or not private.att_can_edit(b) then perform private.fail('Bạn không có quyền gửi bảng công này.'); end if;
  if b.status not in ('draft','returned') then perform private.fail('Bảng công đã được gửi.'); end if;
  select count(*) into n from public.att_lines where batch_id = b.id and b2b_state = 'pending';
  if n > 0 then perform private.fail(format('Còn %s ca "Liền ca" chưa xác nhận. Vui lòng xác nhận hoặc tách ca trước khi gửi.', n)); end if;
  if cardinality(private.att_verifiers(b)) = 0 then
    perform private.fail('Chưa có tài khoản cửa hàng / người yêu cầu để xác nhận bảng công này. TA có thể hoàn tất và gửi HRBP trực tiếp sau hạn.'); end if;
  update public.att_lines set store_status = 'pending', store_note = null, store_by_name = null, store_at = null
   where batch_id = b.id and store_status in ('no_answer');
  update public.att_batches set status = 'with_store', sent_at = now(), sent_by_name = me.display_name,
         due_at = now() + make_interval(days => days::int), updated_at = now() where id = b.id;
  perform private.log(null, 'att_sent', format('%s gửi bảng công %s · %s để xác nhận (hạn %s)', me.display_name, b.label,
            private.att_period_label(b.month, b.half), to_char((now() + make_interval(days => days::int)) at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM')),
          jsonb_build_object('batch', b.id), private.att_verifiers(b));
  return jsonb_build_object('ok', true);
end $$;

-- Store verifies the whole timesheet: every line OK except the disputed ones. disputes = [{line, note}]
create or replace function public.pt_att_verify(batch bigint, disputes jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; d jsonb; n_disp int := 0;
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or me.role <> 'requester' or not private.att_can_see(b) then perform private.fail('Bạn không có quyền xác nhận bảng công này.'); end if;
  if b.status not in ('with_store','store_done','submitted') then perform private.fail('Bảng công không ở bước xác nhận.'); end if;
  if now() >= private.att_deadline(b) then perform private.fail('Đã quá hạn xác nhận của kỳ này. HRBP sẽ quyết định.'); end if;
  update public.att_lines set store_status = 'ok', store_note = null, store_by_name = me.display_name, store_at = now() where batch_id = b.id;
  for d in select value from jsonb_array_elements(coalesce(disputes, '[]')) loop
    if btrim(coalesce(d->>'note','')) = '' then perform private.fail('Vui lòng ghi rõ lý do cho dòng không đồng ý.'); end if;
    update public.att_lines set store_status = 'disputed', store_note = left(btrim(d->>'note'), 300)
     where id = (d->>'line')::bigint and batch_id = b.id;
    if found then n_disp := n_disp + 1; end if;
  end loop;
  update public.att_batches set status = case when status = 'with_store' then 'store_done' else status end,
         store_at = now(), store_by_name = me.display_name, updated_at = now() where id = b.id;
  perform private.log(null, 'att_verified', format('%s xác nhận bảng công %s · %s%s', me.display_name, b.label, private.att_period_label(b.month, b.half),
            case when n_disp > 0 then format(' · %s dòng không đồng ý', n_disp) else ' · đồng ý tất cả' end),
          jsonb_build_object('batch', b.id, 'disputed', n_disp),
          private.att_tas(b) || case when b.status = 'submitted' then private.users_with(array['hrbp']::public.user_role[]) else '{}'::uuid[] end);
  return jsonb_build_object('ok', true, 'disputed', n_disp);
end $$;

-- After HRBP has decided, the store may change ONE line ONCE before the deadline; the line goes back to HRBP.
create or replace function public.pt_att_late(line bigint, agree boolean, note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); l public.att_lines; b public.att_batches;
begin
  select * into l from public.att_lines where id = line for update;
  select * into b from public.att_batches where id = l.batch_id for update;
  if l.id is null or me.role <> 'requester' or not private.att_can_see(b) then perform private.fail('Bạn không có quyền.'); end if;
  if b.status not in ('confirmed','returned') or l.hrbp_status = 'pending' then perform private.fail('Dòng này chưa được HRBP quyết định.'); end if;
  if l.store_late_used then perform private.fail('Mỗi dòng chỉ được cập nhật lại một lần sau khi HRBP quyết định.'); end if;
  if now() >= private.att_deadline(b) then perform private.fail('Đã quá hạn xác nhận của kỳ này.'); end if;
  if btrim(coalesce(note,'')) = '' then perform private.fail('Vui lòng ghi rõ nội dung cập nhật.'); end if;
  update public.att_lines set store_status = case when agree then 'ok' else 'disputed' end, store_note = left(btrim(note), 300),
         store_by_name = me.display_name, store_at = now(), store_late_used = true, hrbp_status = 'pending' where id = l.id;
  update public.att_batches set status = 'submitted', updated_at = now() where id = b.id;
  perform private.log(null, 'att_late', format('%s cập nhật lại 1 dòng sau khi HRBP quyết định · %s · %s · %s', me.display_name, b.label,
            l.msnv, private.dm(l.work_date)), jsonb_build_object('batch', b.id, 'line', l.id),
          private.users_with(array['hrbp']::public.user_role[]) || private.att_tas(b));
  return jsonb_build_object('ok', true);
end $$;

-- ================================================================ TA finalises → HRBP
create or replace function public.pt_att_submit(batch bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches;
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or not private.att_can_edit(b) then perform private.fail('Bạn không có quyền.'); end if;
  if not (b.status in ('store_done','returned') or (b.status = 'with_store' and b.due_at < now())) then
    perform private.fail('Cửa hàng chưa xác nhận và chưa quá hạn 2 ngày.'); end if;
  if exists (select 1 from public.att_lines where batch_id = b.id and b2b_state = 'pending') then
    perform private.fail('Còn ca "Liền ca" chưa xác nhận.'); end if;
  update public.att_lines set store_status = 'no_answer' where batch_id = b.id and store_status = 'pending';
  update public.att_batches set status = 'submitted', submitted_at = now(), submitted_by_name = me.display_name, updated_at = now() where id = b.id;
  perform private.log(null, 'att_submitted', format('%s gửi HRBP bảng công %s · %s%s', me.display_name, b.label, private.att_period_label(b.month, b.half),
            case when b.status = 'with_store' then ' · Cửa hàng chưa xác nhận' else '' end),
          jsonb_build_object('batch', b.id), private.users_with(array['hrbp']::public.user_role[]));
  return jsonb_build_object('ok', true);
end $$;

-- ================================================================ HRBP
-- What HRBP pays on top of the machine figures: adjusted / standard-filled lines, and people over the cap or threshold.
create or replace function public.pt_att_preview(batch bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; r record; cap numeric := private.num_setting('max_hours_month', 90);
  thr numeric := private.num_setting('pay_threshold', 0);
begin
  select * into b from public.att_batches where id = batch;
  if b.id is null or me.role::text not in ('admin','manager','hrbp') then perform private.fail('Không có quyền.'); end if;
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
    'overCap', (select count(*) from (select distinct msnv from public.att_lines where batch_id = b.id) x where private.hours_used(x.msnv, b.month) > cap),
    'overThreshold', case when thr > 0 then (select count(*) from (select distinct msnv from public.att_lines where batch_id = b.id) x
                         where (select coalesce(sum(w_pay), 0) from public.att_lines l2 join public.att_batches b2 on b2.id = l2.batch_id
                                 where l2.msnv = x.msnv and b2.month = b.month) > thr) end);
end $$;

-- p = {acceptAll: true} or {rejects: [{line, note}]} (every other pending line is accepted)
create or replace function public.pt_att_decide(batch bigint, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; d jsonb; n_rej int := 0; lid bigint;
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or me.role::text not in ('admin','manager','hrbp') then perform private.fail('Chỉ HRBP / Manager mới xác nhận bảng công.'); end if;
  if b.status <> 'submitted' then perform private.fail('Bảng công chưa được TA gửi.'); end if;
  if not coalesce((p->>'acceptAll')::boolean, false) then
    for d in select value from jsonb_array_elements(coalesce(p->'rejects', '[]')) loop
      if btrim(coalesce(d->>'note','')) = '' then perform private.fail('Vui lòng ghi lý do cho dòng bị từ chối.'); end if;
      -- rejected: back to the machine figure; unconfirmed hours count 0; TA gets one more round
      update public.att_lines set hrbp_status = 'rejected', hrbp_note = left(btrim(d->>'note'), 300), hrbp_by_name = me.display_name, hrbp_at = now(),
             adj_in = null, adj_out = null, override_actual = false
       where id = (d->>'line')::bigint and batch_id = b.id and hrbp_status = 'pending' returning id into lid;
      if lid is not null then perform private.att_calc(lid); n_rej := n_rej + 1; lid := null; end if;
    end loop;
  end if;
  update public.att_lines set hrbp_status = 'accepted', hrbp_by_name = me.display_name, hrbp_at = now()
   where batch_id = b.id and hrbp_status = 'pending';
  update public.att_batches set status = case when n_rej > 0 then 'returned' else 'confirmed' end,
         decided_at = now(), decided_by_name = me.display_name, updated_at = now() where id = b.id;
  perform private.log(null, 'att_decided', format('%s %s bảng công %s · %s%s', me.display_name,
            case when n_rej > 0 then 'trả lại' else 'xác nhận' end, b.label, private.att_period_label(b.month, b.half),
            case when n_rej > 0 then format(' · %s dòng bị từ chối', n_rej) else '' end),
          jsonb_build_object('batch', b.id, 'rejected', n_rej), private.att_tas(b) || private.att_verifiers(b));
  return jsonb_build_object('ok', true, 'rejected', n_rej, 'status', case when n_rej > 0 then 'returned' else 'confirmed' end);
end $$;

create or replace function public.pt_att_reopen(batch bigint, reason text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches;
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or me.role::text not in ('admin','manager','hrbp') then perform private.fail('Chỉ Admin, Manager hoặc HRBP mới mở lại bảng công.'); end if;
  if btrim(coalesce(reason,'')) = '' then perform private.fail('Vui lòng nhập lý do mở lại.'); end if;
  if b.status in ('draft','with_store','store_done') then perform private.fail('Bảng công chưa khóa.'); end if;
  update public.att_lines set hrbp_status = 'pending' where batch_id = b.id;
  update public.att_batches set status = 'draft', reopen_reason = left(btrim(reason), 300), updated_at = now() where id = b.id;
  perform private.log(null, 'att_reopened', format('%s mở lại bảng công %s · %s: %s', me.display_name, b.label, private.att_period_label(b.month, b.half), btrim(reason)),
          jsonb_build_object('batch', b.id), private.att_tas(b));
  return jsonb_build_object('ok', true);
end $$;

-- ================================================================ View 1: per person, per month
create or replace function public.pt_att_people(month text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); m date := to_date(month, 'YYYY-MM'); pay boolean := private.pay_viewer();
  cap numeric := private.num_setting('max_hours_month', 90); thr numeric := private.num_setting('pay_threshold', 0);
  p1 boolean; p2 boolean; amber boolean;
begin
  if me.role::text not in ('admin','manager','hrbp','cb_lead','cb','ta_lead') then perform private.fail('Không có quyền xem tổng hợp theo người.'); end if;
  p1 := exists (select 1 from public.scan_uploads where scan_uploads.month = m and half = 1 and status = 'ready');
  p2 := exists (select 1 from public.scan_uploads where scan_uploads.month = m and half = 2 and status = 'ready');
  amber := p1 and not p2;                      -- amber = forecast, only after the 1–15 import
  return jsonb_build_object('ok', true, 'month', to_char(m, 'YYYY-MM'), 'cap', cap, 'threshold', case when pay then thr end, 'pay', pay,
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
               'level', case when per.proj > cap or (pay and thr > 0 and per.proj_pay > thr) then 'red'
                             when amber and (per.proj >= 0.8 * cap or (pay and thr > 0 and per.proj_pay >= 0.8 * thr)) then 'amber' end)
             order by per.proj desc, per.msnv)
        from per left join public.people pp on pp.msnv = per.msnv), '[]'));
end $$;

-- ================================================================ Admin: settings, rates, multipliers, holidays, pay calendar, machines
create or replace function private.att_editors(k text) returns text[]
language sql immutable set search_path = '' as $$
  select case
    when k = 'max_hours_month' then array['admin','manager','hrbp','cb_lead']
    when k in ('att_reach_before_min','att_reach_after_min','att_b2b_gap_min','att_reg_guard_days','att_merge_min','att_min_pair_min','att_store_days','att_over_end_min')
      then array['admin','manager','ta_lead']
    when k in ('pay_threshold','rates','multipliers','cycles') then array['admin','manager','cb_lead']
    when k = 'holidays' then array['admin','manager','cb_lead','hrbp','ta_lead']
    when k = 'machines' then array['admin','ta_lead']
    else array['admin'] end $$;

create or replace function private.att_require(k text) returns public.profiles
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if not (me.role::text = any(private.att_editors(k))) then perform private.fail('Bạn không có quyền chỉnh mục này.'); end if;
  return me;
end $$;

create or replace function public.pt_att_admin() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); keys text[] := array['max_hours_month','att_reach_before_min','att_reach_after_min','att_b2b_gap_min',
  'att_reg_guard_days','att_merge_min','att_min_pair_min','att_store_days','att_over_end_min','pay_threshold'];
begin
  if me.role::text not in ('admin','manager','hrbp','cb_lead','ta_lead') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true, 'role', me.role,
    'settings', (select jsonb_object_agg(k, jsonb_build_object('value', private.num_setting(k, null), 'edit', me.role::text = any(private.att_editors(k)))) from unnest(keys) k),
    'edit', jsonb_build_object('rates', me.role::text = any(private.att_editors('rates')), 'multipliers', me.role::text = any(private.att_editors('multipliers')),
                               'holidays', me.role::text = any(private.att_editors('holidays')), 'cycles', me.role::text = any(private.att_editors('cycles')),
                               'machines', me.role::text = any(private.att_editors('machines'))),
    'rates', case when me.role::text in ('admin','manager','hrbp','cb_lead') then coalesce((
       select jsonb_agg(jsonb_build_object('id', r.id, 'positions', r.positions, 'areas', r.areas, 'rate', r.rate, 'from', r.valid_from, 'to', r.valid_to,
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
    'positions', (select jsonb_build_array('store','audit','marketing') || coalesce((select jsonb_agg('sp:' || x) from jsonb_array_elements_text(private.setting('sp_positions','[]')) x), '[]')),
    'areas', coalesce((select jsonb_agg(distinct city order by city) from public.stores), '[]'),
    'machines', case when me.role::text in ('admin','ta_lead','manager') then coalesce((
       select jsonb_agg(jsonb_build_object('id', mc.id, 'name', mc.name, 'store', s.name, 'mall', mc.mall_key, 'event', e.name, 'auto', mc.auto, 'lastSeen', mc.last_seen)
                        order by (num_nonnulls(mc.store_id, mc.mall_key, mc.event_id) = 0) desc, mc.name)
         from public.machines mc left join public.stores s on s.id = mc.store_id left join public.events e on e.id = mc.event_id), '[]') end,
    'malls', coalesce((select jsonb_agg(jsonb_build_object('mall', mn, 'stores', st) order by mn) from (
       select min(mall_name) mn, jsonb_agg(name order by name) st from public.stores group by private.mall_key(mall_name)) g), '[]'),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'machine', machine_name) order by starts_on desc) from public.events), '[]'));
end $$;

create or replace function public.pt_att_setting_save(k text, v numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.att_require(k);
begin
  if k not in ('max_hours_month','att_reach_before_min','att_reach_after_min','att_b2b_gap_min','att_reg_guard_days','att_merge_min',
               'att_min_pair_min','att_store_days','att_over_end_min','pay_threshold') then perform private.fail('Mục cài đặt không hợp lệ.'); end if;
  if v is null or v < 0 or (k = 'max_hours_month' and (v <= 0 or v > 744)) or (k like 'att_%' and v > 1440) then perform private.fail('Giá trị không hợp lệ.'); end if;
  insert into public.settings (key, value) values (k, to_jsonb(v)) on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end $$;

-- p = {id?, positions: [...], areas: [...], rate, from, to, note}
create or replace function public.pt_pay_rate_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.att_require('rates'); rid bigint := nullif(p->>'id','')::bigint;
  pos text[] := coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p->'positions','[]')) x), '{}');
  ar text[] := coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p->'areas','[]')) x), '{}');
  rt int; vf date := nullif(p->>'from','')::date; vt date := nullif(p->>'to','')::date;
begin
  rt := nullif(p->>'rate','')::int;
  if rt is null or rt <= 0 then perform private.fail('Đơn giá phải là số dương.'); end if;
  if vf is not null and vt is not null and vt < vf then perform private.fail('Ngày kết thúc phải sau ngày bắt đầu.'); end if;
  if rid is not null and exists (select 1 from public.att_lines l join public.att_batches b on b.id = l.batch_id where l.rate_id = rid and b.status = 'confirmed') then
    perform private.fail('Đơn giá này đã dùng cho bảng công đã chốt. Vui lòng thêm dòng mới có ngày hiệu lực.'); end if;
  if rid is null then
    insert into public.pay_rates (positions, areas, rate, valid_from, valid_to, note, updated_by) values (pos, ar, rt, vf, vt, coalesce(p->>'note',''), me.id) returning id into rid;
  else
    update public.pay_rates set positions = pos, areas = ar, rate = rt, valid_from = vf, valid_to = vt, note = coalesce(p->>'note',''),
           updated_by = me.id, updated_at = now() where id = rid;
  end if;
  perform private.att_recalc_open();
  return jsonb_build_object('ok', true, 'id', rid);
end $$;

create or replace function public.pt_pay_rate_delete(rid bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.att_require('rates');
begin
  if exists (select 1 from public.att_lines l join public.att_batches b on b.id = l.batch_id where l.rate_id = rid and b.status = 'confirmed') then
    perform private.fail('Đơn giá này đã dùng cho bảng công đã chốt, không xóa được.'); end if;
  delete from public.pay_rates where id = rid;
  perform private.att_recalc_open();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.pt_pay_mult_save(bucket text, factor numeric) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.att_require('multipliers');
begin
  if factor is not null and (factor <= 0 or factor > 10) then perform private.fail('Hệ số phải từ 0 đến 10.'); end if;
  update public.hour_multipliers set factor = pt_pay_mult_save.factor, updated_by = me.id, updated_at = now() where hour_multipliers.bucket = pt_pay_mult_save.bucket;
  if not found then perform private.fail('Loại giờ không hợp lệ.'); end if;
  perform private.att_recalc_open();
  return jsonb_build_object('ok', true);
end $$;

-- p = {kind: "fixed", md: "MM-DD", name, active} | {kind: "dated", d: "YYYY-MM-DD", name}; delete = true removes it
create or replace function public.pt_holiday_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.att_require('holidays'); nm text := btrim(coalesce(p->>'name',''));
begin
  if p->>'kind' = 'fixed' then
    if coalesce((p->>'delete')::boolean, false) then delete from public.holidays_fixed where md = p->>'md';
    else
      if nm = '' or coalesce(p->>'md','') !~ '^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' then perform private.fail('Nhập ngày (MM-DD) và tên ngày lễ.'); end if;
      insert into public.holidays_fixed (md, name, active) values (p->>'md', nm, coalesce((p->>'active')::boolean, true))
      on conflict (md) do update set name = excluded.name, active = excluded.active;
    end if;
  elsif p->>'kind' = 'dated' then
    if coalesce((p->>'delete')::boolean, false) then delete from public.holidays_dated where d = (p->>'d')::date;
    else
      if nm = '' or nullif(p->>'d','') is null then perform private.fail('Nhập ngày và tên ngày lễ.'); end if;
      insert into public.holidays_dated (d, name) values ((p->>'d')::date, nm) on conflict (d) do update set name = excluded.name;
    end if;
  else perform private.fail('Loại ngày lễ không hợp lệ.'); end if;
  perform private.att_recalc_open();
  return jsonb_build_object('ok', true);
end $$;

-- p = {id?, code, kind, month: "YYYY-MM", half, msnv: [...], storeDeadline: "YYYY-MM-DDTHH:MI", cbDeadline, payDate, note, delete}
create or replace function public.pt_pay_cycle_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.att_require('cycles'); cid bigint := nullif(p->>'id','')::bigint; k text := p->>'kind';
  ms text[] := (select array_agg(lpad(regexp_replace(x, '\D', '', 'g'), 6, '0')) from jsonb_array_elements_text(coalesce(p->'msnv','[]')) x where regexp_replace(x, '\D', '', 'g') <> '');
begin
  if coalesce((p->>'delete')::boolean, false) then
    delete from public.pay_cycles where id = cid; return jsonb_build_object('ok', true);
  end if;
  if k not in ('normal','split','early') or nullif(p->>'code','') is null then perform private.fail('Thiếu mã kỳ hoặc loại kỳ.'); end if;
  if k = 'early' and coalesce(cardinality(ms), 0) = 0 then perform private.fail('Kỳ trả sớm cần danh sách MSNV.'); end if;
  if cid is null then
    insert into public.pay_cycles (code, kind, month, half, msnv, store_deadline, cb_deadline, pay_date, note, updated_by)
    values (p->>'code', k, to_date(p->>'month','YYYY-MM'), case when k <> 'normal' then (p->>'half')::smallint end, case when k = 'early' then ms end,
            (p->>'storeDeadline')::timestamp, (p->>'cbDeadline')::date, (p->>'payDate')::date, coalesce(p->>'note',''), me.id) returning id into cid;
  else
    update public.pay_cycles set code = p->>'code', kind = k, month = to_date(p->>'month','YYYY-MM'), half = case when k <> 'normal' then (p->>'half')::smallint end,
           msnv = case when k = 'early' then ms end, store_deadline = (p->>'storeDeadline')::timestamp, cb_deadline = (p->>'cbDeadline')::date,
           pay_date = (p->>'payDate')::date, note = coalesce(p->>'note',''), updated_by = me.id, updated_at = now() where id = cid;
  end if;
  return jsonb_build_object('ok', true, 'id', cid);
end $$;

-- p = {store: "<store name>"} | {mall: "<mall name>"} | {event: <id>} | {} (unmapped)
create or replace function public.pt_att_machine_save(machine bigint, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.att_require('machines');
begin
  update public.machines set
    store_id = (select id from public.stores where name = p->>'store'),
    mall_key = case when p->>'store' is null and p->>'event' is null then private.mall_key(p->>'mall') end,
    event_id = nullif(p->>'event','')::bigint, auto = false
   where id = machine;
  if not found then perform private.fail('Không tìm thấy máy.'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- rebuild a period (after mapping machines or changing a setting)
create or replace function public.pt_att_rebuild(month text, half int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_uploader();
begin
  perform pg_advisory_xact_lock(hashtext('att_build'));
  return private.att_build(to_date(month, 'YYYY-MM'), half::smallint);
end $$;

-- ================================================================ C&B export
create table if not exists public.att_exports (
  id         bigint generated always as identity primary key,
  cycle_id   bigint references public.pay_cycles(id) on delete set null,
  version    text not null check (version in ('within','actual')),
  by_id      uuid references public.profiles(id),
  by_name    text,
  at         timestamptz not null default now(),
  people     int, rows_missing int,
  file_id    text
);
alter table public.att_exports enable row level security;

create or replace function private.cycle_halves(c public.pay_cycles) returns smallint[]
language sql immutable set search_path = '' as $$ select case when c.half is null then array[1,2]::smallint[] else array[c.half] end $$;

-- What the export button shows before download (any C&B-allowed role).
create or replace function public.pt_att_export_check(cycle bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); c public.pay_cycles;
begin
  if me.role::text not in ('admin','manager','hrbp','cb_lead','cb') then perform private.fail('Không có quyền tải bảng lương.'); end if;
  select * into c from public.pay_cycles where id = cycle;
  if c.id is null then perform private.fail('Không tìm thấy kỳ lương.'); end if;
  return jsonb_build_object('ok', true, 'cycle', jsonb_build_object('id', c.id, 'code', c.code, 'kind', c.kind, 'payDate', c.pay_date, 'cbDeadline', c.cb_deadline),
    'batches', (select jsonb_object_agg(status, n) from (select b.status, count(*) n from public.att_batches b
                 where b.month = c.month and b.half = any(private.cycle_halves(c)) group by 1) s),
    'people', (select count(distinct l.msnv) from public.att_lines l join public.att_batches b on b.id = l.batch_id
                where b.month = c.month and b.half = any(private.cycle_halves(c)) and b.status = 'confirmed'
                  and (c.msnv is null or l.msnv = any(c.msnv))),
    'last', (select jsonb_build_object('by', by_name, 'at', at, 'version', version) from public.att_exports where cycle_id = c.id order by id desc limit 1));
end $$;

-- Service role only (Apps Script, after it has verified the user's login). Confirmed lines of a cycle, by person and by person × place.
create or replace function public.pt_att_export_data(uid uuid, cycle bigint, version text) returns jsonb
language plpgsql security definer set search_path = '' as $$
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
                 case when w then w_conv else a_conv end conv, case when w then w_pay else a_pay end pay, bhalf from ln)
    select jsonb_build_object('ok', true, 'cycle', jsonb_build_object('code', c.code, 'kind', c.kind, 'payDate', c.pay_date, 'month', to_char(c.month, 'YYYY-MM')),
      'version', case when w then 'within' else 'actual' end,
      'people', coalesce((select jsonb_agg(jsonb_build_object('msnv', x.msnv, 'name', p.full_name, 'rd', x.rd, 'rn', x.rn, 'hd', x.hd, 'hn', x.hn,
                    'total', x.rd + x.rn + x.hd + x.hn, 'conv', x.conv, 'pay', x.pay, 'paidEarly', coalesce(e.paid, 0)) order by x.msnv)
          from (select msnv, sum(rd) rd, sum(rn) rn, sum(hd) hd, sum(hn) hn, sum(conv) conv,
                       coalesce(sum(pay) filter (where not (bhalf = 1 and exists (select 1 from early where early.msnv = v.msnv))), 0) pay
                  from v group by msnv) x
          left join public.people p on p.msnv = x.msnv left join early e on e.msnv = x.msnv), '[]'),
      'stores', coalesce((select jsonb_agg(jsonb_build_object('msnv', y.msnv, 'name', p.full_name, 'place', y.place, 'rd', y.rd, 'rn', y.rn, 'hd', y.hd, 'hn', y.hn,
                    'total', y.rd + y.rn + y.hd + y.hn, 'conv', y.conv, 'pay', y.pay) order by y.place, y.msnv)
          from (select msnv, place, sum(rd) rd, sum(rn) rn, sum(hd) hd, sum(hn) hn, sum(conv) conv, sum(pay) pay from v group by 1, 2) y
          left join public.people p on p.msnv = y.msnv), '[]'),
      'exportId', (select max(id) from public.att_exports where cycle_id = c.id)));
end $$;

create or replace function public.pt_att_export_file(export bigint, file_id text, people int, missing int) returns jsonb
language sql security definer set search_path = '' as $$
  update public.att_exports set file_id = pt_att_export_file.file_id, people = pt_att_export_file.people, rows_missing = missing where id = export
  returning jsonb_build_object('ok', true) $$;

-- ================================================================ grants
do $$ declare f text; begin
  foreach f in array array['pt_att_upload_begin(jsonb)','pt_att_upload_rows(bigint,jsonb)','pt_att_upload_finish(bigint)','pt_att_periods()',
    'pt_att_batches(text,integer)','pt_att_batch(bigint)','pt_att_line_save(jsonb)','pt_att_send(bigint)','pt_att_verify(bigint,jsonb)',
    'pt_att_late(bigint,boolean,text)','pt_att_submit(bigint)','pt_att_preview(bigint)','pt_att_decide(bigint,jsonb)','pt_att_reopen(bigint,text)',
    'pt_att_people(text)','pt_att_admin()','pt_att_setting_save(text,numeric)','pt_pay_rate_save(jsonb)','pt_pay_rate_delete(bigint)',
    'pt_pay_mult_save(text,numeric)','pt_holiday_save(jsonb)','pt_pay_cycle_save(jsonb)','pt_att_machine_save(bigint,jsonb)','pt_att_rebuild(text,integer)',
    'pt_att_export_check(bigint)','pt_ta_candidates()','pt_ta_save(bigint,text,date[],date[])'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  revoke all on function public.pt_att_export_data(uuid, bigint, text) from public, anon, authenticated;
  revoke all on function public.pt_att_export_file(bigint, text, int, int) from public, anon, authenticated;
  grant execute on function public.pt_att_export_data(uuid, bigint, text) to service_role;
  grant execute on function public.pt_att_export_file(bigint, text, int, int) to service_role;
end $$;
grant select, insert, update, delete on public.pay_rates, public.hour_multipliers, public.holidays_fixed, public.holidays_dated, public.pay_cycles,
  public.machines, public.scan_uploads, public.scans, public.att_batches, public.att_lines, public.att_exports to service_role;
revoke all on schema private from public, anon, authenticated;
