-- Managers approve / reject like HRBP (16/12/2026)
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
grant execute on function public.pt_decide(bigint, boolean, text) to authenticated;
