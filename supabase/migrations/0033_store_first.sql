-- 0033: new timesheet order (Luan, 30/12/2026). Needs 0023-0025, 0012. Safe to re-run; run again after any re-run of 0012, 0021 or 0023.
--   scans uploaded → the STORE (requester) checks and corrects → TA checks and corrects, or returns it to the store → HRBP → C&B
-- Status:  with_store = with the store · store_done = with TA · returned = HRBP gave it back to TA · submitted = with HRBP · confirmed
--   * An upload hands every new timesheet to its store at once (2 days, never past the pay cycle's store deadline). A timesheet nobody can
--     verify (unknown machine, store without an account, deadline already gone) starts at TA.
--   * Store changes need a reason; when it doesn't know the time it flags the line for TA. All other lines count as agreed.
--   * Store late: TA may take over; unanswered lines are marked "Cửa hàng chưa xác nhận" (no_answer).
--   * att_lines.adj_* = the figures that count now; adj_role says who set them; adj_log keeps every change (store, TA, cleared, rejected).

alter table public.att_batches add column if not exists back_reason text, add column if not exists back_by_name text, add column if not exists back_at timestamptz;
alter table public.att_lines add column if not exists adj_role text check (adj_role in ('store','ta')),
  add column if not exists adj_log jsonb not null default '[]', add column if not exists ta_note text;
update public.att_lines set adj_role = 'ta' where adj_role is null and (adj_in is not null or adj_out is not null or override_actual);
update public.att_batches set status = 'store_done' where status = 'draft';   -- draft now only exists while an upload is being built

-- ================================================================ helpers
create or replace function private.att_open_for_store(b public.att_batches) returns boolean
language sql stable security definer set search_path = '' as $$
  select b.status = 'with_store' and now() < coalesce(private.att_deadline(b), 'infinity') $$;

create or replace function private.att_overdue(b public.att_batches) returns boolean
language sql stable security definer set search_path = '' as $$
  select b.status = 'with_store' and (b.due_at < now() or now() >= coalesce(private.att_deadline(b), 'infinity')) $$;

create or replace function private.att_due(b public.att_batches) returns timestamptz
language sql stable security definer set search_path = '' as $$
  select least(now() + make_interval(days => private.num_setting('att_store_days', 2)::int), private.att_deadline(b)) $$;

create or replace function private.att_log(l public.att_lines, act text, who text, role_ text, why text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select l.adj_log || jsonb_build_object('act', act, 'by', who, 'role', role_, 'in', private.att_ts(l.adj_in), 'out', private.att_ts(l.adj_out),
    'ot', l.override_actual, 'why', why, 'at', now()) $$;

-- after a build: drop empty timesheets, hand the new ones to their store
create or replace function private.att_release(m date, h smallint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.att_batches; v uuid[]; due timestamptz; n_store int := 0; n_ta int := 0;
begin
  perform private.ensure_cycle(m);
  delete from public.att_batches x where x.month = m and x.half = h and x.status in ('draft','with_store','store_done')
     and not exists (select 1 from public.att_lines l where l.batch_id = x.id);
  for b in select * from public.att_batches x where x.month = m and x.half = h and x.status = 'draft' order by x.label for update loop
    v := private.att_verifiers(b);
    if cardinality(v) = 0 or now() >= coalesce(private.att_deadline(b), 'infinity') then
      update public.att_batches set status = 'store_done', updated_at = now() where id = b.id; n_ta := n_ta + 1; continue;
    end if;
    due := private.att_due(b);
    update public.att_batches set status = 'with_store', sent_at = now(), due_at = due, updated_at = now() where id = b.id;
    perform private.log(null, 'att_sent', format('Bảng công %s · %s đã có. Vui lòng kiểm tra và xác nhận trước %s', b.label,
              private.att_period_label(b.month, b.half), to_char(due at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM')),
            jsonb_build_object('batch', b.id), v);
    n_store := n_store + 1;
  end loop;
  return jsonb_build_object('sent', n_store, 'toTa', n_ta);
end $$;

create or replace function public.pt_att_upload_finish(upload bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_uploader(); u public.scan_uploads; unknown jsonb; stats jsonb; n_people int;
begin
  select * into u from public.scan_uploads where id = upload for update;
  if u.id is null or u.status <> 'loading' or u.uploaded_by <> me.id then perform private.fail('Phiên tải dữ liệu không còn hiệu lực. Vui lòng tải lại.'); end if;
  if u.rows_in = 0 then delete from public.scan_uploads where id = u.id; perform private.fail('File không có dòng chấm công hợp lệ.'); end if;
  perform pg_advisory_xact_lock(hashtext('att_build'));
  select coalesce(jsonb_agg(distinct s.msnv), '[]'), count(distinct s.msnv) into unknown, n_people
    from public.scans s where s.upload_id = u.id and not exists (select 1 from public.people p where p.msnv = s.msnv);
  select count(distinct msnv) into n_people from public.scans where upload_id = u.id;
  delete from public.scan_uploads where month = u.month and half = u.half and id <> u.id
    and (status in ('ready','replaced','error') or (status = 'loading' and id < u.id));   -- older unfinished tries go too
  update public.scan_uploads set status = 'ready', people = n_people, unknown_codes = unknown where id = u.id;
  stats := private.att_build(u.month, u.half);
  stats := stats || private.att_release(u.month, u.half);
  update public.scan_uploads set built_at = now(), message = stats->>'message' where id = u.id;
  perform private.log(null, 'att_uploaded',
    format('%s tải chấm công %s · %s dòng · %s người', me.display_name, private.att_period_label(u.month, u.half), u.rows_in, n_people),
    jsonb_build_object('month', u.month, 'half', u.half, 'upload', u.id),
    private.users_with(array['admin','ta_lead']::public.user_role[]));
  return jsonb_build_object('ok', true, 'upload', u.id, 'rows', u.rows_in, 'bad', u.rows_bad, 'people', n_people,
    'unknownCodes', unknown, 'build', stats);
end $$;

create or replace function public.pt_att_rebuild(month text, half int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_uploader(); stats jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('att_build'));
  stats := private.att_build(to_date(month, 'YYYY-MM'), half::smallint);
  return stats || private.att_release(to_date(month, 'YYYY-MM'), half::smallint);
end $$;

-- ================================================================ JSON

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
    'override', l.override_actual, 'adjRole', l.adj_role, 'log', l.adj_log, 'taNote', l.ta_note,
    'w', jsonb_build_object('rd', l.w_reg_day, 'rn', l.w_reg_night, 'hd', l.w_hol_day, 'hn', l.w_hol_night, 'conv', l.w_conv),
    'a', jsonb_build_object('rd', l.a_reg_day, 'rn', l.a_reg_night, 'hd', l.a_hol_day, 'hn', l.a_hol_night, 'conv', l.a_conv),
    'planned', l.planned_conv,
    'pay', case when pay then jsonb_build_object('w', l.w_pay, 'a', l.a_pay, 'rate', l.rate) end,
    'store', jsonb_build_object('status', l.store_status, 'note', l.store_note, 'by', l.store_by_name, 'at', l.store_at, 'lateUsed', l.store_late_used),
    'hrbp', jsonb_build_object('status', l.hrbp_status, 'note', l.hrbp_note, 'by', l.hrbp_by_name, 'at', l.hrbp_at))
    from (select 1) one left join public.people p on p.msnv = l.msnv left join public.tickets t on t.id = l.ticket_id $$;

create or replace function private.att_is_issue(l public.att_lines) returns boolean
language sql immutable set search_path = '' as $$
  select l.flags && array['no_scan','missing_in','missing_out','wrong_location','over_end','no_shift','unknown_person','registration']
      or l.b2b_state = 'pending' or l.store_status = 'disputed' or l.hrbp_status = 'rejected'
      or (l.adj_role = 'store' and l.hrbp_status = 'pending') or (l.ta_note is not null and l.store_status = 'pending') $$;

create or replace function private.att_batch_json(b public.att_batches) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', b.id, 'month', to_char(b.month, 'YYYY-MM'), 'half', b.half, 'period', private.att_period_label(b.month, b.half),
    'label', b.label, 'unit', b.unit_key, 'status', b.status,
    'overdue', private.att_overdue(b), 'backReason', b.back_reason, 'backBy', b.back_by_name, 'backAt', b.back_at,
    'dueAt', b.due_at, 'deadline', private.att_deadline(b), 'sentAt', b.sent_at, 'sentBy', b.sent_by_name,
    'storeAt', b.store_at, 'storeBy', b.store_by_name, 'submittedAt', b.submitted_at, 'submittedBy', b.submitted_by_name,
    'decidedAt', b.decided_at, 'decidedBy', b.decided_by_name, 'reopenReason', b.reopen_reason,
    'lines', (select count(*) from public.att_lines l where l.batch_id = b.id),
    'issues', (select count(*) from public.att_lines l where l.batch_id = b.id and private.att_is_issue(l)),
    'b2bPending', (select count(*) from public.att_lines l where l.batch_id = b.id and l.b2b_state = 'pending'),
    'adjusted', (select count(*) from public.att_lines l where l.batch_id = b.id and (l.adj_in is not null or l.adj_out is not null or l.override_actual)),
    'storeAdjusted', (select count(*) from public.att_lines l where l.batch_id = b.id and l.adj_role = 'store'),
    'noAnswer', (select count(*) from public.att_lines l where l.batch_id = b.id and l.store_status = 'no_answer'),
    'disputed', (select count(*) from public.att_lines l where l.batch_id = b.id and l.store_status = 'disputed'),
    'rejected', (select count(*) from public.att_lines l where l.batch_id = b.id and l.hrbp_status = 'rejected'),
    'conv', (select coalesce(sum(w_conv), 0) from public.att_lines l where l.batch_id = b.id),
    'people', (select count(distinct msnv) from public.att_lines l where l.batch_id = b.id)) $$;

create or replace function public.pt_att_batch(batch bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; pay boolean := private.pay_viewer(); dl timestamptz; ta boolean; st boolean;
begin
  select * into b from public.att_batches where id = batch;
  if b.id is null or not private.att_can_see(b) then perform private.fail('Không tìm thấy bảng công hoặc bạn không có quyền xem.'); end if;
  dl := private.att_deadline(b);
  ta := private.att_can_edit(b);
  st := me.role = 'requester' and private.att_open_for_store(b);
  return jsonb_build_object('ok', true, 'batch', private.att_batch_json(b), 'pay', pay, 'noStore', cardinality(private.att_verifiers(b)) = 0,
    'can', jsonb_build_object(
      'edit', (ta and b.status in ('store_done','returned')) or st,
      'submit', ta and b.status in ('store_done','returned'),
      'sendBack', ta and b.status in ('store_done','returned') and now() < coalesce(dl, 'infinity') and cardinality(private.att_verifiers(b)) > 0,
      'take', ta and private.att_overdue(b),
      'verify', st,
      'late', me.role = 'requester' and b.status = 'confirmed' and now() < dl,
      'decide', me.role::text in ('admin','manager','hrbp') and b.status = 'submitted',
      'reopen', me.role::text in ('admin','manager','hrbp') and b.status in ('submitted','returned','confirmed')),
    'lines', coalesce((select jsonb_agg(private.att_line_json(l, pay) order by private.att_is_issue(l) desc, l.work_date, l.std_start nulls last, l.msnv)
                         from public.att_lines l where l.batch_id = b.id), '[]'));
end $$;

-- ================================================================ store or TA: change one line
-- p = {line, in: "YYYY-MM-DDTHH:MI" | null, out, reason, override: bool, clear: bool, b2b: "confirm" | "split" (TA only), flag: note | "" (store only)}

create or replace function public.pt_att_line_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); l public.att_lines; b public.att_batches; ni timestamp; no_ timestamp; rsn text := btrim(coalesce(p->>'reason',''));
  st boolean := me.role = 'requester'; who text := case when me.role = 'requester' then 'store' else 'ta' end;
begin
  select * into b from public.att_batches where id = (select batch_id from public.att_lines where id = (p->>'line')::bigint) for update;
  select * into l from public.att_lines where id = (p->>'line')::bigint for update;
  if l.id is null or not (case when st then private.att_can_see(b) else private.att_can_edit(b) end) then perform private.fail('Bạn không có quyền chỉnh dòng này.'); end if;
  if st and not private.att_open_for_store(b) then perform private.fail('Bảng công không còn ở bước cửa hàng, chưa chỉnh được.'); end if;
  if not st and b.status not in ('store_done','returned') then perform private.fail('Bảng công đang ở bước khác, chưa chỉnh được.'); end if;

  if p->>'b2b' in ('confirm','split') then
    if st then perform private.fail('TA xác nhận Liền ca. Nếu giờ chưa đúng, vui lòng sửa giờ hoặc nhờ TA kiểm tra.'); end if;
    if p->>'b2b' = 'confirm' then
      update public.att_lines set b2b_state = 'confirmed' where id = l.id and b2b_state is not null;
    else
      update public.att_lines set b2b_state = 'split',
        scan_in = case when in_src = 'b2b' then null else scan_in end, in_src = case when in_src = 'b2b' then null else in_src end,
        scan_out = case when out_src = 'b2b' then null else scan_out end, out_src = case when out_src = 'b2b' then null else out_src end
       where id = l.id and b2b_state is not null;
    end if;
  elsif p ? 'flag' then
    if not st then perform private.fail('Chỉ cửa hàng mới nhờ TA kiểm tra.'); end if;
    update public.att_lines set store_status = case when btrim(coalesce(p->>'flag','')) = '' then 'pending' else 'disputed' end,
           store_note = nullif(left(btrim(coalesce(p->>'flag','')), 300), ''), store_by_name = me.display_name, store_at = now() where id = l.id;
  elsif coalesce((p->>'clear')::boolean, false) then
    update public.att_lines set adj_in = null, adj_out = null, adj_reason = null, adj_by_name = null, adj_at = null, adj_role = null, override_actual = false,
           hrbp_status = case when hrbp_status = 'rejected' then 'pending' else hrbp_status end where id = l.id returning * into l;
    update public.att_lines set adj_log = private.att_log(l, 'clear', me.display_name, who, null) where id = l.id;
  else
    begin
      ni := nullif(p->>'in','')::timestamp; no_ := nullif(p->>'out','')::timestamp;
    exception when others then perform private.fail('Giờ không hợp lệ.'); end;
    if rsn = '' then perform private.fail('Vui lòng nhập lý do điều chỉnh.'); end if;
    if ni is not null and no_ is not null and no_ <= ni then perform private.fail('Giờ ra phải sau giờ vào.'); end if;
    if (ni is not null and abs(extract(epoch from ni - l.work_date::timestamp)) > 2 * 86400)
       or (no_ is not null and abs(extract(epoch from no_ - l.work_date::timestamp)) > 2 * 86400) then
      perform private.fail('Giờ điều chỉnh phải nằm quanh ngày làm việc.'); end if;
    update public.att_lines set adj_in = ni, adj_out = no_, adj_reason = left(rsn, 300), adj_by_name = me.display_name, adj_at = now(), adj_role = who,
           override_actual = coalesce((p->>'override')::boolean, false),
           store_status = case when st then 'pending' else store_status end, store_note = case when st then null else store_note end,
           hrbp_status = case when hrbp_status = 'rejected' then 'pending' else hrbp_status end
     where id = l.id returning * into l;
    update public.att_lines set adj_log = private.att_log(l, 'set', me.display_name, who, l.adj_reason) where id = l.id;
  end if;
  perform private.att_calc(l.id);
  select * into l from public.att_lines where id = l.id;
  return jsonb_build_object('ok', true, 'line', private.att_line_json(l, private.pay_viewer()));
end $$;

-- ================================================================ store → TA
-- Every line counts as agreed except the flagged ones (saved line by line, or passed here as [{line, note}]).
create or replace function public.pt_att_verify(batch bigint, disputes jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; d jsonb; n_disp int; n_adj int;
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or me.role <> 'requester' or not private.att_can_see(b) then perform private.fail('Bạn không có quyền xác nhận bảng công này.'); end if;
  if b.status <> 'with_store' then perform private.fail('Bảng công không ở bước cửa hàng xác nhận.'); end if;
  if not private.att_open_for_store(b) then perform private.fail('Đã quá hạn xác nhận của kỳ này. TA và HRBP sẽ quyết định.'); end if;
  for d in select value from jsonb_array_elements(coalesce(disputes, '[]')) loop
    if btrim(coalesce(d->>'note','')) = '' then perform private.fail('Vui lòng ghi rõ lý do cho dòng cần TA kiểm tra.'); end if;
    update public.att_lines set store_status = 'disputed', store_note = left(btrim(d->>'note'), 300) where id = (d->>'line')::bigint and batch_id = b.id;
  end loop;
  update public.att_lines set store_status = case when store_status = 'disputed' then 'disputed' else 'ok' end,
         store_note = case when store_status = 'disputed' then store_note end, store_by_name = me.display_name, store_at = now() where batch_id = b.id;
  select count(*) filter (where store_status = 'disputed'), count(*) filter (where adj_role = 'store') into n_disp, n_adj from public.att_lines where batch_id = b.id;
  update public.att_batches set status = 'store_done', store_at = now(), store_by_name = me.display_name, updated_at = now() where id = b.id;
  perform private.log(null, 'att_verified', format('%s xác nhận bảng công %s · %s%s%s', me.display_name, b.label, private.att_period_label(b.month, b.half),
            case when n_adj > 0 then format(' · đã sửa %s dòng', n_adj) else '' end,
            case when n_disp > 0 then format(' · nhờ TA kiểm tra %s dòng', n_disp) when n_adj = 0 then ' · đồng ý tất cả' else '' end),
          jsonb_build_object('batch', b.id, 'disputed', n_disp, 'adjusted', n_adj), private.att_tas(b));
  return jsonb_build_object('ok', true, 'disputed', n_disp, 'adjusted', n_adj);
end $$;

-- ================================================================ TA → store (again), or TA takes over from a late store
-- lines = [{line, note}]: the lines the store must look at (optional when there is a reason for the whole timesheet)
create or replace function public.pt_att_return(batch bigint, reason text, lines jsonb default '[]') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; d jsonb; n int := 0; due timestamptz; v uuid[];
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or not private.att_can_edit(b) then perform private.fail('Bạn không có quyền trả lại bảng công này.'); end if;
  if b.status not in ('store_done','returned') then perform private.fail('Bảng công không ở bước TA kiểm tra.'); end if;
  if now() >= coalesce(private.att_deadline(b), 'infinity') then perform private.fail('Đã quá hạn cửa hàng xác nhận của kỳ này. TA vui lòng tự điều chỉnh.'); end if;
  v := private.att_verifiers(b);
  if cardinality(v) = 0 then perform private.fail('Chưa có tài khoản cửa hàng / người yêu cầu để nhận lại bảng công này.'); end if;
  update public.att_lines set ta_note = null, store_status = case when store_status = 'no_answer' then 'pending' else store_status end where batch_id = b.id;
  for d in select value from jsonb_array_elements(coalesce(lines, '[]')) loop
    if btrim(coalesce(d->>'note','')) = '' then perform private.fail('Vui lòng ghi lý do cho dòng trả lại.'); end if;
    update public.att_lines set ta_note = left(btrim(d->>'note'), 300), store_status = 'pending', store_note = null where id = (d->>'line')::bigint and batch_id = b.id;
    if found then n := n + 1; end if;
  end loop;
  if n = 0 and btrim(coalesce(reason,'')) = '' then perform private.fail('Vui lòng nhập lý do trả lại.'); end if;
  due := private.att_due(b);
  update public.att_batches set status = 'with_store', sent_at = now(), sent_by_name = me.display_name, due_at = due,
         back_reason = nullif(left(btrim(coalesce(reason,'')), 300), ''), back_by_name = me.display_name, back_at = now(), updated_at = now() where id = b.id;
  perform private.log(null, 'att_returned', format('%s trả lại bảng công %s · %s%s%s. Vui lòng xem lại trước %s', me.display_name, b.label, private.att_period_label(b.month, b.half),
            case when n > 0 then format(' · %s dòng cần xem', n) else '' end, case when btrim(coalesce(reason,'')) <> '' then ': ' || left(btrim(reason), 300) else '' end,
            to_char(due at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM')), jsonb_build_object('batch', b.id, 'lines', n), v);
  return jsonb_build_object('ok', true, 'lines', n);
end $$;

create or replace function public.pt_att_take(batch bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches;
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or not private.att_can_edit(b) then perform private.fail('Bạn không có quyền.'); end if;
  if not private.att_overdue(b) then perform private.fail('Cửa hàng chưa xác nhận và chưa quá hạn.'); end if;
  update public.att_lines set store_status = 'no_answer' where batch_id = b.id and store_status = 'pending';
  update public.att_batches set status = 'store_done', updated_at = now() where id = b.id;
  perform private.log(null, 'att_taken', format('%s tiếp tục bảng công %s · %s vì cửa hàng chưa xác nhận đúng hạn', me.display_name, b.label,
            private.att_period_label(b.month, b.half)), jsonb_build_object('batch', b.id), private.att_verifiers(b));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.pt_att_late(line bigint, agree boolean, note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); l public.att_lines; b public.att_batches;
begin
  select * into l from public.att_lines where id = line for update;
  select * into b from public.att_batches where id = l.batch_id for update;
  if l.id is null or me.role <> 'requester' or not private.att_can_see(b) then perform private.fail('Bạn không có quyền.'); end if;
  if b.status <> 'confirmed' or l.hrbp_status = 'pending' then perform private.fail('Dòng này chưa được HRBP quyết định.'); end if;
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

-- ================================================================ TA → HRBP
create or replace function public.pt_att_submit(batch bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); b public.att_batches; n int; n_ta int; n_na int;
begin
  select * into b from public.att_batches where id = batch for update;
  if b.id is null or not private.att_can_edit(b) then perform private.fail('Bạn không có quyền.'); end if;
  if b.status = 'with_store' then perform private.fail('Bảng công đang ở bước cửa hàng xác nhận.'); end if;
  if b.status not in ('store_done','returned') then perform private.fail('Bảng công không ở bước TA kiểm tra.'); end if;
  select count(*) into n from public.att_lines where batch_id = b.id and b2b_state = 'pending';
  if n > 0 then perform private.fail(format('Còn %s ca "Liền ca" chưa xác nhận. Vui lòng xác nhận hoặc tách ca trước khi gửi.', n)); end if;
  update public.att_lines set store_status = 'no_answer' where batch_id = b.id and store_status = 'pending';
  select count(*) filter (where adj_role = 'ta' and hrbp_status = 'pending' and store_status in ('ok','disputed') and adj_at > coalesce(store_at, '-infinity')),
         count(*) filter (where store_status = 'no_answer') into n_ta, n_na from public.att_lines where batch_id = b.id;
  update public.att_batches set status = 'submitted', submitted_at = now(), submitted_by_name = me.display_name, updated_at = now() where id = b.id;
  perform private.log(null, 'att_submitted', format('%s gửi HRBP bảng công %s · %s%s%s', me.display_name, b.label, private.att_period_label(b.month, b.half),
            case when n_ta > 0 then format(' · TA điều chỉnh %s dòng sau khi cửa hàng xác nhận', n_ta) else '' end,
            case when n_na > 0 then format(' · %s dòng cửa hàng chưa xác nhận', n_na) else '' end),
          jsonb_build_object('batch', b.id),
          private.users_with(array['hrbp']::public.user_role[]) || case when n_ta > 0 then private.att_verifiers(b) else '{}'::uuid[] end);
  return jsonb_build_object('ok', true);
end $$;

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
      update public.att_lines x set adj_log = private.att_log(x, 'reject', me.display_name, 'hrbp', left(btrim(d->>'note'), 300))
       where id = (d->>'line')::bigint and batch_id = b.id and hrbp_status = 'pending';
      update public.att_lines set hrbp_status = 'rejected', hrbp_note = left(btrim(d->>'note'), 300), hrbp_by_name = me.display_name, hrbp_at = now(),
             adj_in = null, adj_out = null, adj_role = null, adj_reason = null, adj_by_name = null, adj_at = null, override_actual = false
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
          jsonb_build_object('batch', b.id, 'rejected', n_rej), private.att_tas(b) || case when n_rej > 0 then '{}'::uuid[] else private.att_verifiers(b) end);   -- a return is TA's work first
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
  update public.att_batches set status = 'store_done', reopen_reason = left(btrim(reason), 300), updated_at = now() where id = b.id;
  perform private.log(null, 'att_reopened', format('%s mở lại bảng công %s · %s: %s', me.display_name, b.label, private.att_period_label(b.month, b.half), btrim(reason)),
          jsonb_build_object('batch', b.id), private.att_tas(b));
  return jsonb_build_object('ok', true);
end $$;

-- ================================================================ To-do counters (menu badge, "Việc cần làm")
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
    'resets', case when me.role = 'admin' then (select count(distinct profile_id) from public.reset_requests where resolved_at is null and profile_id is not null) else 0 end,
    -- requester: every timesheet waiting for them; it stays here until they send it, not until they open it
    'attTodo', case when me.role = 'requester' then coalesce((
       select jsonb_agg(jsonb_build_object('id', b.id, 'label', b.label, 'period', private.att_period_label(b.month, b.half), 'dueAt', b.due_at, 'late', b.due_at < now(),
                'back', b.back_at is not null, 'reason', b.back_reason) order by b.due_at, b.label)
         from public.att_batches b where b.status = 'with_store' and private.att_can_see(b) and private.att_open_for_store(b)), '[]') else '[]'::jsonb end,
    'attTa', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status in ('store_done','returned') and private.att_can_edit(b)) else 0 end,
    'attLate', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status = 'with_store' and private.att_overdue(b) and private.att_can_edit(b)) else 0 end,
    'attHr', case when me.role in ('hrbp','manager','admin') then (select count(*) from public.att_batches where status = 'submitted') else 0 end);
end $$;

drop function if exists public.pt_att_send(bigint);
revoke all on function public.pt_att_return(bigint, text, jsonb), public.pt_att_take(bigint) from public, anon;
grant execute on function public.pt_att_return(bigint, text, jsonb), public.pt_att_take(bigint) to authenticated;
revoke all on schema private from public, anon, authenticated;
