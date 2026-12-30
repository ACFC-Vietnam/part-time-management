-- 0032: "Ca cần xếp" timed out once the RRT shifts were in (223 requests). Same output, faster. Needs 0031. Safe to re-run; run again after 0002 / 0011 / 0027.
--  * pt_ta_shifts sorted on the ticket JSON, and Postgres built that JSON once per sort key (4 times per ticket). MATERIALIZED builds it once.
--  * owner_names worked out the ticket's group once per responsibility row; now once per ticket.
--  * store_month_usage read every ticket day / slot of the month for each ticket; now only those of the same store.

create or replace function public.pt_ta_shifts() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); today date := private.today(); from_d date := private.today() - 30;
begin
  if me.role not in ('admin','manager','hrbp','ta_lead','ta') then perform private.fail('Không có quyền.'); end if;
  return jsonb_build_object('ok', true, 'today', today, 'from', from_d,
    'shifts', coalesce((
      with y as materialized (
        select private.ticket_json(t, today) || jsonb_build_object(
          'dates', (select coalesce(jsonb_object_agg(dd, v), '{}') from (
             select s.work_date::text dd, jsonb_build_object(
               'total', count(*) filter (where s.status <> 'cancelled'),
               'filled', count(*) filter (where s.status = 'filled'),
               'open', count(*) filter (where s.status = 'open'),
               'urgent', bool_or(d.urgent),
               'people', coalesce(jsonb_agg(jsonb_build_object('name', p.full_name, 'msnv', a.msnv, 'pic', a.assigned_by_name) order by s.seq)
                                  filter (where a.id is not null), '[]')) v
               from public.slots s
               join public.ticket_days d on d.ticket_id = s.ticket_id and d.work_date = s.work_date
               left join public.assignments a on a.slot_id = s.id and a.released_at is null
               left join public.people p on p.msnv = a.msnv
              where s.ticket_id = t.id and s.work_date >= from_d
              group by s.work_date) q)) x
        from public.tickets t
       where t.status = 'approved' and private.can_see(t)
         and exists (select 1 from public.slots s where s.ticket_id = t.id and s.work_date >= from_d))
      select jsonb_agg(x order by (x->>'urgent')::boolean desc, x->>'store', x->>'start', (x->>'id')::bigint) from y), '[]'));
end $$;

create or replace function private.owner_names(t public.tickets) returns text
language sql stable security definer set search_path = '' as $$
  with g as materialized (select private.ticket_group(t) grp)
  select coalesce(string_agg(distinct p.display_name, ', '), '')
    from g, public.responsibilities r join public.profiles p on p.id = r.ta_id and p.active
   where r.ticket_type = t.type and (r.brand_code = '*' or r.brand_code = t.brand_code or r.brand_code = g.grp) and (r.region = '*' or r.region = t.region) $$;

create or replace function private.store_month_usage(t public.tickets) returns jsonb
language sql stable security definer set search_path = '' as $$
  with months as materialized (
    select distinct date_trunc('month', work_date)::date m from public.ticket_days
     where ticket_id = t.id and (headcount > 0 or requested > 0)),
  rel as materialized (                      -- tickets of the same store (or overlapping audit pools)
    select x.id, x.status from public.tickets x where t.store_id is not null and x.store_id = t.store_id and x.status in ('pending','approved')
    union all
    select x.id, x.status from public.tickets x where t.store_id is null and x.status in ('pending','approved')
       and case when t.type = 'sale_project' then x.type = 'sale_project' and x.event_id = t.event_id
                else x.type = 'audit' and exists (select 1 from public.ticket_stores a join public.ticket_stores b on b.store_id = a.store_id
                                                   where a.ticket_id = x.id and b.ticket_id = t.id) end),
  req as (
    select mo.m, sum(z.headcount) shifts, sum(z.headcount) filter (where r.status = 'pending') pend, count(distinct r.id) tickets
      from rel r cross join lateral (select d.headcount, date_trunc('month', d.work_date)::date m from public.ticket_days d where d.ticket_id = r.id and d.headcount > 0) z
      join months mo on mo.m = z.m group by mo.m),
  asg as (
    select mo.m, count(z.id) shifts, count(distinct z.msnv) people
      from rel r cross join lateral (select a.id, a.msnv, date_trunc('month', s.work_date)::date m
                                       from public.slots s join public.assignments a on a.slot_id = s.id and a.released_at is null
                                      where s.ticket_id = r.id and s.status <> 'cancelled') z
      join months mo on mo.m = z.m where r.status = 'approved' group by mo.m)
  select coalesce(jsonb_agg(jsonb_build_object('m', to_char(mo.m, 'YYYY-MM'),
           'req', coalesce(q.shifts, 0), 'pending', coalesce(q.pend, 0), 'tickets', coalesce(q.tickets, 0),
           'filled', coalesce(g.shifts, 0), 'people', coalesce(g.people, 0)) order by mo.m), '[]')
    from months mo left join req q on q.m = mo.m left join asg g on g.m = mo.m $$;
