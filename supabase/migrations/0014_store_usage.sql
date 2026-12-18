-- 0014: store part-time usage per month on the ticket (HRBP · Manager · Admin only).
-- For each month the ticket's days fall in: part-time shifts the store has requested that month
-- (pending + approved tickets, people × days after reductions) and what TA has assigned so far
-- (active assignments, distinct part-timers). An audit pool counts the audit pools that share a store.
-- Safe to re-run. If 0002 or 0010 is re-run, re-run this file afterwards (it replaces ticket_json).

create or replace function private.usage_viewer() returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_role('admin','manager','hrbp') $$;

create or replace function private.store_month_usage(t public.tickets) returns jsonb
language sql stable security definer set search_path = '' as $$
  with months as (
    select distinct date_trunc('month', work_date)::date m from public.ticket_days
     where ticket_id = t.id and (headcount > 0 or requested > 0)),
  rel as (                                   -- tickets of the same store (or overlapping audit pools)
    select x.id, x.status from public.tickets x
     where x.status in ('pending','approved')
       and case when t.store_id is not null then x.store_id = t.store_id
                else x.type = 'audit' and exists (select 1 from public.ticket_stores a join public.ticket_stores b on b.store_id = a.store_id
                                                   where a.ticket_id = x.id and b.ticket_id = t.id) end),
  req as (
    select mo.m, sum(d.headcount) shifts, sum(d.headcount) filter (where r.status = 'pending') pend, count(distinct r.id) tickets
      from months mo join public.ticket_days d on date_trunc('month', d.work_date)::date = mo.m and d.headcount > 0
      join rel r on r.id = d.ticket_id group by mo.m),
  asg as (
    select mo.m, count(a.id) shifts, count(distinct a.msnv) people
      from months mo join public.slots s on date_trunc('month', s.work_date)::date = mo.m and s.status <> 'cancelled'
      join rel r on r.id = s.ticket_id and r.status = 'approved'
      join public.assignments a on a.slot_id = s.id and a.released_at is null group by mo.m)
  select coalesce(jsonb_agg(jsonb_build_object('m', to_char(mo.m, 'YYYY-MM'),
           'req', coalesce(q.shifts, 0), 'pending', coalesce(q.pend, 0), 'tickets', coalesce(q.tickets, 0),
           'filled', coalesce(g.shifts, 0), 'people', coalesce(g.people, 0)) order by mo.m), '[]')
    from months mo left join req q on q.m = mo.m left join asg g on g.m = mo.m $$;

-- ---------------------------------------------------------------- ticket_json (0010) + use for HRBP / Manager / Admin
create or replace function private.ticket_json(t public.tickets, today date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'row', t.id, 'id', t.id, 'code', t.code, 'type', t.type, 'state', t.status, 'valid', 'OK',
    'brand', t.brand_code, 'city', t.city, 'region', t.region, 'store', private.store_label(t),
    'stores', case when t.type = 'audit' then (select coalesce(jsonb_agg(s.name order by s.name), '[]') from public.ticket_stores ts join public.stores s on s.id = ts.store_id where ts.ticket_id = t.id) else '[]'::jsonb end,
    'start', private.hhmm(t.shift_start), 'end', private.hhmm(t.shift_end), 'position', t.position,
    'event', (select name from public.events where id = t.event_id),
    'reason', t.reason, 'note', t.note, 'by', t.requester_label, 'urgent', t.urgent, 'urgentReason', t.urgent_reason,
    'backdate', t.backdate, 'backdateRef', t.backdate_ref,
    'decisionNote', t.decision_note, 'cancelReason', t.cancel_reason,
    'decidedBy', (select display_name from public.profiles where id = t.decided_by),
    'firstRequest', to_char(t.created_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'),
    'lastUpdate', to_char(t.updated_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY HH24:MI'),
    'days', coalesce((select jsonb_object_agg(work_date::text, headcount) from public.ticket_days where ticket_id = t.id and headcount > 0), '{}'),
    'requested', coalesce((select jsonb_object_agg(work_date::text, requested) from public.ticket_days where ticket_id = t.id), '{}'),
    'urgentDays', coalesce((select jsonb_agg(work_date order by work_date) from public.ticket_days where ticket_id = t.id and urgent), '[]'),
    'upcoming', (select count(*) from public.ticket_days where ticket_id = t.id and headcount > 0 and work_date >= today and t.status in ('pending','approved')),
    'mine', private.can_assign(t), 'owner', private.owner_names(t))
  || case when private.ft_viewer() then jsonb_build_object('ft', private.ft_summary(t), 'ftAt', t.ft_at_submit) else '{}'::jsonb end
  || case when private.usage_viewer() then jsonb_build_object('use', private.store_month_usage(t)) else '{}'::jsonb end $$;
