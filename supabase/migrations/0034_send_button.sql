-- 0034: stores are not notified by the upload; TA / TA Lead / Admin press "Gửi cửa hàng kiểm tra" (Luan, 30/12/2026 17:44).
-- Needs 0033; run again after any re-run of 0033. Safe to re-run.
--   draft = uploaded, not sent to the store yet (the store can't see it). Timesheets nobody can verify still go straight to TA.
--   The store's 2 days start when it is sent.

-- after a build: drop empty timesheets; the ones without a store to ask go to TA; the rest wait for the button
create or replace function private.att_release(m date, h smallint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare b public.att_batches; n_wait int := 0; n_ta int := 0;
begin
  perform private.ensure_cycle(m);
  delete from public.att_batches x where x.month = m and x.half = h and x.status in ('draft','with_store','store_done')
     and not exists (select 1 from public.att_lines l where l.batch_id = x.id);
  for b in select * from public.att_batches x where x.month = m and x.half = h and x.status = 'draft' order by x.label for update loop
    if cardinality(private.att_verifiers(b)) = 0 or now() >= coalesce(private.att_deadline(b), 'infinity') then
      update public.att_batches set status = 'store_done', updated_at = now() where id = b.id; n_ta := n_ta + 1;
    else n_wait := n_wait + 1; end if;
  end loop;
  return jsonb_build_object('waiting', n_wait, 'toTa', n_ta);
end $$;

-- the button: one timesheet (batch), or every unsent one of the period that this person looks after
create or replace function public.pt_att_send(month text, half int, batch bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); m date := to_date(month, 'YYYY-MM'); b public.att_batches; v uuid[]; due timestamptz; n int := 0; n_ta int := 0;
begin
  if me.role::text not in ('admin','ta_lead','ta') then perform private.fail('Bạn không có quyền gửi bảng công.'); end if;
  for b in select * from public.att_batches x where x.status = 'draft' and (case when batch is null then x.month = m and x.half = pt_att_send.half else x.id = batch end) order by x.label for update loop
    if not private.att_can_edit(b) then continue; end if;
    v := private.att_verifiers(b);
    if cardinality(v) = 0 or now() >= coalesce(private.att_deadline(b), 'infinity') then
      update public.att_batches set status = 'store_done', updated_at = now() where id = b.id; n_ta := n_ta + 1; continue;
    end if;
    due := private.att_due(b);
    update public.att_batches set status = 'with_store', sent_at = now(), sent_by_name = me.display_name, due_at = due, updated_at = now() where id = b.id;
    perform private.log(null, 'att_sent', format('Bảng công %s · %s đã có. Vui lòng kiểm tra và xác nhận trước %s', b.label,
              private.att_period_label(b.month, b.half), to_char(due at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI DD/MM')),
            jsonb_build_object('batch', b.id), v);
    n := n + 1;
  end loop;
  if n + n_ta = 0 then perform private.fail('Không có bảng công nào chờ gửi trong phạm vi của bạn.'); end if;
  return jsonb_build_object('ok', true, 'sent', n, 'toTa', n_ta);
end $$;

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
      'send', ta and b.status = 'draft',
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
    'attDraft', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status = 'draft' and private.att_can_edit(b)) else 0 end,
    'attTa', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status in ('store_done','returned') and private.att_can_edit(b)) else 0 end,
    'attLate', case when me.role in ('ta','ta_lead','admin') then (select count(*) from public.att_batches b where b.status = 'with_store' and private.att_overdue(b) and private.att_can_edit(b)) else 0 end,
    'attHr', case when me.role in ('hrbp','manager','admin') then (select count(*) from public.att_batches where status = 'submitted') else 0 end);
end $$;

revoke all on function public.pt_att_send(text, int, bigint) from public, anon;
grant execute on function public.pt_att_send(text, int, bigint) to authenticated;
revoke all on schema private from public, anon, authenticated;
