-- 0030: repeatable sync from the RRT Vertical while both systems run side by side. Needs 0005. Safe to re-run.
-- New requests are created with pt_import_rrt. Known ones (legacy code + store + month) are updated in place, slot by slot (date + number),
-- so ids and codes stay the same. A request that anyone has edited on the site (any log entry other than ours) is left alone ("kept").
-- payload = {tickets: [as pt_import_rrt], all_keys: ["code|STORE|YYYYMM", …], from: "YYYY-MM-DD"}; all_keys only in the last call:
-- untouched requests that are no longer in the RRT are cancelled. Service role only.
create or replace function public.pt_rrt_sync(payload jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare
  tk jsonb; dy jsonb; sl jsonb; one jsonb; t public.tickets; s public.slots; a public.assignments; want text; m text; ch boolean; gone int;
  n_new int := 0; n_upd int := 0; n_same int := 0; n_kept int := 0; n_gone int := 0; known int; errs jsonb := '[]'; kept jsonb := '[]';
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'not allowed'; end if;
  for tk in select value from jsonb_array_elements(coalesce(payload->'tickets', '[]')) loop
    begin
      select x.* into t from public.tickets x
       where x.legacy_code = tk->>'legacy_code'
         and exists (select 1 from public.ticket_days d where d.ticket_id = x.id and to_char(d.work_date, 'YYYYMM') = tk->>'month')
         and (exists (select 1 from public.stores st where st.id = x.store_id and st.name = tk->>'store')
           or exists (select 1 from public.ticket_stores ts join public.stores st on st.id = ts.store_id where ts.ticket_id = x.id and st.name = tk->>'store'))
       order by x.id limit 1;
      if t.id is null then
        one := public.pt_import_rrt(jsonb_build_object('tickets', jsonb_build_array(tk)), false);
        n_new := n_new + (one->>'tickets')::int; errs := errs || (one->'errors');
        continue;
      end if;
      if exists (select 1 from public.ticket_log l where l.ticket_id = t.id and l.action not in ('imported', 'rrt_sync')) then
        n_kept := n_kept + 1; kept := kept || to_jsonb(t.code); continue; end if;

      ch := false;
      for dy in select value from jsonb_array_elements(tk->'days') loop
        for sl in select value from jsonb_array_elements(dy->'slots') loop
          m := coalesce(sl->>'msnv', '');
          want := case when sl->>'status' = 'filled' and m <> '' then 'filled' when sl->>'status' = 'cancelled' then 'cancelled' else 'open' end;
          select * into s from public.slots where ticket_id = t.id and work_date = (dy->>'date')::date and seq = (sl->>'seq')::int;
          if s.id is null then
            insert into public.ticket_days (ticket_id, work_date, requested, headcount) values (t.id, (dy->>'date')::date, 0, 0)
            on conflict (ticket_id, work_date) do nothing;
            insert into public.slots (ticket_id, work_date, seq, status, legacy_id) values (t.id, (dy->>'date')::date, (sl->>'seq')::int, 'open', sl->>'legacy_id')
            returning * into s;
            ch := true;
          end if;
          select * into a from public.assignments where slot_id = s.id and released_at is null;
          if a.id is not null and (want <> 'filled' or a.msnv <> m) then
            update public.assignments set released_at = now(), release_reason = 'Đổi trên RRT' where id = a.id;
            a := null; ch := true;
          end if;
          if want = 'filled' and a.id is null then
            insert into public.people (msnv, full_name, verified, active) values (m, coalesce(nullif(sl->>'name', ''), m), false, true) on conflict (msnv) do nothing;
            insert into public.assignments (slot_id, msnv, assigned_by_name, assigned_at)
            values (s.id, m, coalesce(nullif(sl->>'ta', ''), 'RRT'), coalesce((sl->>'assigned_at')::timestamptz, now()));
            ch := true;
          end if;
          if s.status::text <> want then
            update public.slots set status = want::public.slot_status,
                   cancel_reason = case when want = 'cancelled' then 'Đã hủy trên RRT' end, cancelled_at = case when want = 'cancelled' then now() end
             where id = s.id;
            ch := true;
          end if;
        end loop;
      end loop;

      -- shifts deleted from the RRT
      with rrt as (select (d.value->>'date')::date dd, (x.value->>'seq')::int q
                     from jsonb_array_elements(tk->'days') d, jsonb_array_elements(d.value->'slots') x),
      gone_slots as (update public.slots z set status = 'cancelled', cancel_reason = 'Đã xóa trên RRT', cancelled_at = now()
                 where z.ticket_id = t.id and z.status <> 'cancelled' and not exists (select 1 from rrt where rrt.dd = z.work_date and rrt.q = z.seq)
                 returning z.id),
      rel as (update public.assignments y set released_at = now(), release_reason = 'Đã xóa trên RRT'
               where y.slot_id in (select id from gone_slots) and y.released_at is null returning 1)
      select count(*) into gone from gone_slots;
      if gone > 0 then ch := true; end if;

      if t.note is distinct from coalesce(tk->>'note', '') or t.reason is distinct from coalesce(nullif(tk->>'reason', ''), 'Nhập từ RRT') then ch := true; end if;
      if not ch then n_same := n_same + 1; continue; end if;
      update public.ticket_days d set
             requested = (select count(*) from public.slots z where z.ticket_id = d.ticket_id and z.work_date = d.work_date),
             headcount = (select count(*) from public.slots z where z.ticket_id = d.ticket_id and z.work_date = d.work_date and z.status <> 'cancelled')
       where d.ticket_id = t.id;
      update public.tickets set updated_at = now(), note = coalesce(tk->>'note', ''), reason = coalesce(nullif(tk->>'reason', ''), 'Nhập từ RRT'),
             status = case when exists (select 1 from public.slots z where z.ticket_id = t.id and z.status <> 'cancelled') then 'approved' else 'cancelled' end::public.ticket_status,
             cancel_reason = case when exists (select 1 from public.slots z where z.ticket_id = t.id and z.status <> 'cancelled') then null else 'Đã hủy trên RRT' end
       where id = t.id;
      insert into public.ticket_log (ticket_id, actor_name, action, message) values (t.id, 'Hệ thống', 'rrt_sync', format('Cập nhật từ RRT (%s)', tk->>'legacy_code'));
      n_upd := n_upd + 1;
    exception when others then
      errs := errs || jsonb_build_object('code', tk->>'legacy_code', 'error', sqlerrm);
    end;
  end loop;

  -- whole requests that disappeared from the RRT (last call only); a half-empty sheet must not cancel everything
  if jsonb_typeof(payload->'all_keys') = 'array' then
    create temp table if not exists rrt_live (id bigint, code text, present boolean) on commit drop;
    delete from pg_temp.rrt_live where true;
    insert into pg_temp.rrt_live
    select x.id, x.code, (payload->'all_keys') ? (x.legacy_code || '|' || st.name || '|' || to_char(d.lo, 'YYYYMM'))
      from public.tickets x
      join lateral (select min(work_date) lo from public.ticket_days where ticket_id = x.id) d on true
      join public.stores st on st.id = coalesce(x.store_id, (select min(ts.store_id) from public.ticket_stores ts where ts.ticket_id = x.id))
     where x.legacy_code is not null and x.status = 'approved' and d.lo >= (payload->>'from')::date
       and not exists (select 1 from public.ticket_log l where l.ticket_id = x.id and l.action not in ('imported', 'rrt_sync'));
    select count(*), count(*) filter (where not present) into known, gone from pg_temp.rrt_live;
    if gone > 5 and gone > known * 0.2 then
      errs := errs || jsonb_build_object('code', '', 'error', format('%s/%s yêu cầu không còn trên RRT, chưa hủy. Vui lòng kiểm tra lại RRT.', gone, known));
    elsif gone > 0 then
      update public.assignments y set released_at = now(), release_reason = 'Đã xóa trên RRT'
        from public.slots z where z.id = y.slot_id and y.released_at is null and z.ticket_id in (select id from pg_temp.rrt_live where not present);
      update public.slots set status = 'cancelled', cancel_reason = 'Đã xóa trên RRT', cancelled_at = now()
       where status <> 'cancelled' and ticket_id in (select id from pg_temp.rrt_live where not present);
      update public.ticket_days set headcount = 0 where ticket_id in (select id from pg_temp.rrt_live where not present);
      update public.tickets set status = 'cancelled', cancel_reason = 'Đã xóa trên RRT', updated_at = now() where id in (select id from pg_temp.rrt_live where not present);
      insert into public.ticket_log (ticket_id, actor_name, action, message)
      select id, 'Hệ thống', 'rrt_sync', 'Đã xóa trên RRT' from pg_temp.rrt_live where not present;
      n_gone := gone;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'created', n_new, 'updated', n_upd, 'same', n_same, 'kept', n_kept, 'keptCodes', kept, 'removed', n_gone, 'errors', errs);
end $$;
revoke all on function public.pt_rrt_sync(jsonb) from public, anon, authenticated;
grant execute on function public.pt_rrt_sync(jsonb) to service_role;
