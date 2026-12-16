-- ACFC Part-time Request 2.0 — server-side pieces used only by the Apps Script sync (secret key = service_role)

-- One row per slot, Vertical-style, for the nightly Google Sheet mirror (and the Timesheet Calculator roster sync).
create or replace view public.mirror_slots with (security_invoker = true) as
select t.code as ticket_code, t.id as ticket_id, t.type::text as ticket_type, t.status::text as ticket_status,
       to_char(t.created_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as request_date,
       to_char(t.updated_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as last_update,
       coalesce(t.legacy_code, t.code) as request_code,
       coalesce(s.legacy_id, t.code || '_' || to_char(s.work_date, 'YYYYMMDD') || '_' || lpad(s.seq::text, 2, '0')) as request_id,
       t.brand_code as brand, st.brand_code as store_brand, t.city, t.region,
       coalesce(st.name, 'AUDIT POOL ' || t.city) as store,
       (select string_agg(x.name, '; ' order by x.name) from public.ticket_stores ts join public.stores x on x.id = ts.store_id where ts.ticket_id = t.id) as pool_stores,
       to_char(t.shift_start, 'HH24:MI') as std_start, to_char(t.shift_end, 'HH24:MI') as std_end,
       s.work_date, s.seq, s.status::text as slot_status, t.position, ev.name as event_name,
       t.reason, t.note, d.urgent, t.urgent_reason, t.backdate, t.backdate_ref, t.requester_label,
       a.msnv, p.full_name, p.phone,
       to_char(a.assigned_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI') as assigned_time, a.assigned_by_name as ta_incharge,
       s.cancel_reason
  from public.slots s
  join public.tickets t on t.id = s.ticket_id
  join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
  left join public.stores st on st.id = t.store_id
  left join public.events ev on ev.id = t.event_id
  left join public.assignments a on a.slot_id = s.id and a.released_at is null
  left join public.people p on p.msnv = a.msnv;
revoke all on public.mirror_slots from anon, authenticated;
grant select on public.mirror_slots to service_role;

-- One-off import of the RRT Vertical (slots dated >= cut-over). Idempotent per legacy Request Code + month.
-- Payload built by Apps Script: {tickets:[{legacy_code, type, store, brand, city, start, end, reason, note, created_at, days:[{date, slots:[{seq, status, legacy_id, msnv, name, ta, assigned_at}]}]}]}
create or replace function public.pt_import_rrt(payload jsonb, replace_existing boolean default false) returns jsonb
language plpgsql set search_path = '' as $$
declare
  tk jsonb; dy jsonb; sl jsonb; st public.stores; t public.tickets; req uuid; sid bigint;
  n_t int := 0; n_s int := 0; n_a int := 0; n_skip int := 0; n_people int := 0; errs jsonb := '[]'; ttype public.ticket_type; live int; total int;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'not allowed'; end if;
  for tk in select * from jsonb_array_elements(payload->'tickets') loop
    begin
      select * into st from public.stores where name = tk->>'store';
      if st.id is null then errs := errs || jsonb_build_object('code', tk->>'legacy_code', 'error', 'Không có cửa hàng ' || (tk->>'store')); continue; end if;
      if exists (select 1 from public.tickets where legacy_code = tk->>'legacy_code' and store_id is not distinct from case when tk->>'type' = 'audit' then null else st.id end
                   and exists (select 1 from public.ticket_days d where d.ticket_id = tickets.id and to_char(d.work_date,'YYYYMM') = tk->>'month')) then
        if not replace_existing then n_skip := n_skip + 1; continue; end if;
        delete from public.tickets where legacy_code = tk->>'legacy_code'
          and exists (select 1 from public.ticket_days d where d.ticket_id = tickets.id and to_char(d.work_date,'YYYYMM') = tk->>'month');
      end if;
      ttype := (tk->>'type')::public.ticket_type;
      select id into req from public.profiles where role = 'requester' and requester_kind = 'store' and store_id = st.id and ttype = 'store' limit 1;
      insert into public.tickets (type, requester_id, requester_label, region, city, store_id, brand_code, position, shift_start, shift_end,
                                  reason, note, status, legacy_code, created_at, updated_at, decided_at)
      values (ttype, req, 'Nhập từ RRT · ' || coalesce(tk->>'by',''), st.region, st.city,
              case when ttype = 'audit' then null else st.id end,
              case when ttype = 'audit' then 'AUD' else st.brand_code end,
              coalesce(tk->>'position', 'Part-time Staff'), (tk->>'start')::time, (tk->>'end')::time,
              coalesce(nullif(tk->>'reason',''), 'Nhập từ RRT'), coalesce(tk->>'note',''), 'approved', tk->>'legacy_code',
              coalesce((tk->>'created_at')::timestamptz, now()), now(), now())
      returning * into t;
      update public.tickets set code = 'RRT' || to_char(now() at time zone 'Asia/Ho_Chi_Minh','YYMM') || '-' || lpad(t.id::text, 5, '0') where id = t.id;
      if ttype = 'audit' then insert into public.ticket_stores values (t.id, st.id); end if;
      for dy in select * from jsonb_array_elements(tk->'days') loop
        select count(*) filter (where x->>'status' <> 'cancelled'), count(*) into live, total from jsonb_array_elements(dy->'slots') x;
        insert into public.ticket_days (ticket_id, work_date, requested, headcount) values (t.id, (dy->>'date')::date, total, live);
        for sl in select * from jsonb_array_elements(dy->'slots') loop
          insert into public.slots (ticket_id, work_date, seq, status, legacy_id, cancel_reason, cancelled_at)
          values (t.id, (dy->>'date')::date, (sl->>'seq')::int,
                  case when sl->>'status' = 'filled' and coalesce(sl->>'msnv','') <> '' then 'filled' when sl->>'status' = 'cancelled' then 'cancelled' else 'open' end::public.slot_status,
                  sl->>'legacy_id', case when sl->>'status' = 'cancelled' then 'Đã hủy trên RRT' end, case when sl->>'status' = 'cancelled' then now() end)
          returning id into sid;
          n_s := n_s + 1;
          if sl->>'status' = 'filled' and coalesce(sl->>'msnv','') <> '' then
            insert into public.people (msnv, full_name, verified, active) values (sl->>'msnv', coalesce(nullif(sl->>'name',''), sl->>'msnv'), false, true)
            on conflict (msnv) do nothing;
            if found then n_people := n_people + 1; end if;
            insert into public.assignments (slot_id, msnv, assigned_by_name, assigned_at)
            values (sid, sl->>'msnv', coalesce(nullif(sl->>'ta',''), 'RRT'), coalesce((sl->>'assigned_at')::timestamptz, now()));
            n_a := n_a + 1;
          end if;
        end loop;
      end loop;
      if not exists (select 1 from public.ticket_days where ticket_id = t.id and headcount > 0) then
        update public.tickets set status = 'cancelled', cancel_reason = 'Đã hủy trên RRT' where id = t.id;
      end if;
      insert into public.ticket_log (ticket_id, actor_name, action, message)
      values (t.id, 'Hệ thống', 'imported', format('Nhập từ RRT (%s)', tk->>'legacy_code'));
      n_t := n_t + 1;
    exception when others then
      errs := errs || jsonb_build_object('code', tk->>'legacy_code', 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('ok', true, 'tickets', n_t, 'slots', n_s, 'assignments', n_a, 'skipped', n_skip, 'newPeople', n_people, 'errors', errs);
end $$;
revoke all on function public.pt_import_rrt(jsonb, boolean) from public, anon, authenticated;
grant execute on function public.pt_import_rrt(jsonb, boolean) to service_role;

-- Lets the sync script check a caller of "Đồng bộ ngay": is this access token an active admin?
create or replace function public.pt_sync_whoami(uid uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('role', role, 'active', active, 'name', display_name) from public.profiles
   where id = uid and current_user in ('service_role', 'postgres', 'supabase_admin') $$;
revoke all on function public.pt_sync_whoami(uuid) from public, anon, authenticated;
grant execute on function public.pt_sync_whoami(uuid) to service_role;
