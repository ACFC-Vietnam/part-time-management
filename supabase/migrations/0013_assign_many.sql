-- TA assignment, both ways (17/12/2026): "Theo ca" (pick open slots across requests → one part-timer)
-- and "Theo người" (pick a part-timer → slots that fit). Every rule stays in pt_ta_save (0011).
-- Safe to re-run.

-- One part-timer's month hours and every active shift they hold (all tickets), to show what fits.
create or replace function public.pt_ta_person(msnv text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
#variable_conflict use_variable
declare me public.profiles := private.me(); pp public.people; from_d date := private.today() - 31;
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  select * into pp from public.people p where p.msnv = pt_ta_person.msnv;
  if pp.msnv is null then perform private.fail('Không tìm thấy nhân viên part-time ' || msnv || '.'); end if;
  return jsonb_build_object('ok', true, 'msnv', pp.msnv, 'name', pp.full_name, 'active', pp.active and pp.verified,
    'maxHoursMonth', coalesce((private.setting('max_hours_month','94'))::numeric, 94),
    'hours', private.hours_map(pp.msnv, from_d),
    'busy', coalesce((
      select jsonb_agg(jsonb_build_object('ticket', t.id, 'code', t.code, 'date', s.work_date, 'start', private.hhmm(t.shift_start), 'end', private.hhmm(t.shift_end),
                                          'store', private.store_label(t)) order by s.work_date, t.shift_start)
        from public.assignments a join public.slots s on s.id = a.slot_id join public.tickets t on t.id = s.ticket_id
       where a.msnv = pp.msnv and a.released_at is null and s.work_date >= from_d - 1), '[]'));
end $$;

-- items = [{ticket: <id>, dates: ["YYYY-MM-DD", …]}, …]. Runs pt_ta_save per request; one request's refusal never blocks the others.
create or replace function public.pt_ta_assign_many(msnv text, items jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_variable
declare me public.profiles := private.me(); it jsonb; r jsonb; out jsonb := '[]'; tid bigint; ds date[]; n_add int := 0; n_fail int := 0; code text;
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
      n_add := n_add + jsonb_array_length(r->'added');
      n_fail := n_fail + (select count(*) from jsonb_object_keys(r->'fails'));
    exception when others then
      out := out || jsonb_build_object('ticket', tid, 'code', code, 'added', '[]'::jsonb, 'error', sqlerrm);
      n_fail := n_fail + coalesce(array_length(ds, 1), 0);
    end;
  end loop;
  return jsonb_build_object('ok', true, 'results', out, 'added', n_add, 'failed', n_fail, 'msnv', msnv,
    'hours', private.hours_map(msnv, private.today() - 31), 'maxHoursMonth', coalesce((private.setting('max_hours_month','94'))::numeric, 94));
end $$;

revoke all on function public.pt_ta_person(text), public.pt_ta_assign_many(text, jsonb) from public, anon;
grant execute on function public.pt_ta_person(text), public.pt_ta_assign_many(text, jsonb) to authenticated;
revoke all on schema private from public, anon, authenticated;
