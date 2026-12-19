-- 0024: small additions for the Phase 2 screens. Needs 0023. Safe to re-run.
--  * pt_pay_cycles(): pay cycles with batch progress, for the C&B "Bảng lương" tab (+ the export script address)
--  * pt_inbox(): also returns the timesheet batch of att_* notifications so the site can open it
--  * setting export_url: the Apps Script web app that builds the payroll Excel (set by Admin)

insert into public.settings (key, value) values ('export_url', '""'), ('att_over_end_min', '30') on conflict (key) do nothing;

-- volatile, not stable: it creates missing pay cycles, and Supabase runs stable RPCs in a read-only transaction
create or replace function public.pt_pay_cycles() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  if me.role::text not in ('admin','manager','hrbp','cb_lead','cb') then perform private.fail('Không có quyền xem kỳ lương.'); end if;
  perform private.ensure_cycle(date_trunc('month', private.today())::date);
  perform private.ensure_cycle((date_trunc('month', private.today()) - interval '1 month')::date);
  return jsonb_build_object('ok', true, 'exportUrl', coalesce(private.setting('export_url') #>> '{}', ''),
    'cycles', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'kind', c.kind, 'month', to_char(c.month, 'YYYY-MM'), 'half', c.half,
        'people', coalesce(cardinality(c.msnv), 0), 'storeDeadline', c.store_deadline, 'cbDeadline', c.cb_deadline, 'payDate', c.pay_date, 'note', c.note,
        'batches', (select jsonb_object_agg(status, n) from (select b.status, count(*) n from public.att_batches b
                     where b.month = c.month and b.half = any(private.cycle_halves(c)) group by 1) s),
        'last', (select jsonb_build_object('by', e.by_name, 'at', e.at, 'version', e.version) from public.att_exports e where e.cycle_id = c.id order by e.id desc limit 1))
      order by c.month desc, c.half nulls first, c.code) from public.pay_cycles c where c.month >= private.today() - 400), '[]'));
end $$;

create or replace function public.pt_inbox(lim int default 60) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me();
begin
  return jsonb_build_object('ok', true,
    'unread', (select count(*) from public.inbox where user_id = me.id and read_at is null),
    'items', coalesce((select jsonb_agg(x) from (
       select jsonb_build_object('id', l.id, 'ticket', l.ticket_id, 'code', t.code, 'action', l.action, 'message', l.message, 'by', l.actor_name,
              'at', to_char(l.created_at at time zone 'Asia/Ho_Chi_Minh','DD/MM HH24:MI'), 'read', i.read_at is not null, 'urgent', t.urgent,
              'batch', nullif(l.detail->>'batch', '')::bigint) x
         from public.inbox i join public.ticket_log l on l.id = i.log_id left join public.tickets t on t.id = l.ticket_id
        where i.user_id = me.id order by l.created_at desc limit least(greatest(lim,1),200)) q), '[]'));
end $$;

-- Admin: set the export script address (Admin ▸ Cài đặt also works through pt_admin_setting_save)
create or replace function public.pt_att_export_url_save(url text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.require_admin();
begin
  if coalesce(url, '') <> '' and url !~ '^https://script\.google\.com/' then perform private.fail('Địa chỉ phải là Apps Script web app (https://script.google.com/…).'); end if;
  insert into public.settings (key, value) values ('export_url', to_jsonb(coalesce(url, ''))) on conflict (key) do update set value = excluded.value;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.pt_pay_cycles(), public.pt_inbox(int), public.pt_att_export_url_save(text) from public, anon;
grant execute on function public.pt_pay_cycles(), public.pt_inbox(int), public.pt_att_export_url_save(text) to authenticated;
revoke all on schema private from public, anon, authenticated;
