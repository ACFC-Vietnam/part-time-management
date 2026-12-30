-- Admin can send a request for any open store (Yêu cầu Part-time ▸ Tạo yêu cầu). Same rules and approval as a store's own request.
-- The ticket belongs to the store's account, so the store sees and manages it; a store without an account yet: the ticket stays with the Admin.
-- Replaces pt_submit (0011): run again after any re-run of 0011. Safe to re-run.
create or replace function public.pt_submit(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me public.profiles := private.me(); req public.profiles; st public.stores; r jsonb; lid bigint;
begin
  if me.role not in ('requester', 'admin') then perform private.fail('Chỉ tài khoản yêu cầu (Cửa hàng / Audit / Bộ phận) mới tạo yêu cầu.'); end if;
  perform private.check_days_cap(p);
  if me.role = 'requester' then return private.create_ticket(me, p, 'request'); end if;

  select * into st from public.stores where name = p->>'store' and status not ilike 'closed%';
  if st.id is null then perform private.fail('Vui lòng chọn 1 cửa hàng.'); end if;
  select * into req from public.profiles where role = 'requester' and requester_kind = 'store' and store_id = st.id and active limit 1;
  if req.id is null then req := me; req.requester_kind := 'store'; req.store_id := st.id; end if;
  r := private.create_ticket(req, (p - 'type') - 'eventId', 'request');
  update public.tickets set requester_label = requester_label || ' (Admin tạo hộ)' where id = (r->>'id')::bigint;
  update public.ticket_log set message = message || ' · Admin tạo hộ' where ticket_id = (r->>'id')::bigint and action = 'submitted' returning id into lid;
  if req.id <> me.id and lid is not null then insert into public.inbox (user_id, log_id) values (req.id, lid) on conflict do nothing; end if;
  return r;
end $$;
