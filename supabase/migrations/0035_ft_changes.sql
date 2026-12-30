-- 0035: what changed in full-time recruitment since the last actual headcount file (Luan, 30/12/2026). Needs 0010, 0031; run again after any re-run of them.
--   opened = requests still being recruited (NEW MASTER, Processing) with a request date after the cut-off date
--   done   = Onboarded / Transfer after the cut-off · accept = Accept Offer now
--   cancel / hold = became Cancel / On hold after the cut-off. NEW MASTER dates almost none of them, so the day is, in this order: the sheet's own date,
--   the day the request left the Processing list, the day the sync first saw the status. At the first sync older rows get no day and are not counted,
--   unless the request itself was made after the cut-off.

create table if not exists public.ft_left (req_id text primary key, req_date date, left_on date not null);
create table if not exists public.ft_status (       -- every Cancel / On hold row of NEW MASTER; request IDs repeat in the sheet, rn tells them apart
  req_id text not null, kind text not null check (kind in ('cancel', 'hold')), rn int not null,
  skey text not null, store_name text not null, position text not null, req_date date, since date, gone_on date, primary key (req_id, kind, rn));
create index if not exists ft_status_skey_idx on public.ft_status (skey);
alter table public.ft_left enable row level security; alter table public.ft_status enable row level security;
revoke all on public.ft_left, public.ft_status from anon, authenticated;
grant select, insert, update, delete on public.ft_left, public.ft_status to service_role;

create or replace function public.pt_ft_replace(rows jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare n int; m int; miss jsonb; was jsonb;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'not allowed'; end if;
  if jsonb_typeof(rows) <> 'array' then raise exception 'rows must be an array'; end if;
  select coalesce(jsonb_agg(distinct jsonb_build_object('id', req_id, 'd', req_date)), '[]') into was from public.ft_open_requests where req_id is not null;
  delete from public.ft_open_requests where true;
  insert into public.ft_open_requests (store_id, store_name, req_id, brand, region, position, job_level, hiring_type,
                                       req_date, open_date, std_close_date, sla, pic, src_row)
  select s.id, x.nm, nullif(btrim(r->>'req_id'),''), nullif(btrim(r->>'brand'),''), nullif(btrim(r->>'region'),''),
         coalesce(nullif(btrim(r->>'position'),''), '(không rõ vị trí)'), nullif(btrim(r->>'job_level'),''), nullif(btrim(r->>'hiring_type'),''),
         nullif(r->>'req_date','')::date, nullif(r->>'open_date','')::date, nullif(r->>'std_close_date','')::date,
         nullif(btrim(r->>'sla'),''), nullif(btrim(r->>'pic'),''), nullif(r->>'src_row','')::int
    from jsonb_array_elements(rows) r
    cross join lateral (select regexp_replace(upper(btrim(r->>'store')), '\s+', ' ', 'g') as nm) x
    left join public.stores s on s.name = x.nm
   where coalesce(btrim(r->>'store'), '') <> '';
  -- the day a request left the Processing list: dates a Cancel / On hold that NEW MASTER doesn't date. An empty read is not a change.
  if exists (select 1 from public.ft_open_requests) then
    insert into public.ft_left (req_id, req_date, left_on)
    select w->>'id', (w->>'d')::date, private.today() from jsonb_array_elements(was) w
     where not exists (select 1 from public.ft_open_requests f where f.req_id = w->>'id' and f.req_date is not distinct from (w->>'d')::date)
    on conflict (req_id) do update set req_date = excluded.req_date, left_on = excluded.left_on;
    delete from public.ft_left l where exists (select 1 from public.ft_open_requests f where f.req_id = l.req_id and f.req_date is not distinct from l.req_date);
  end if;
  select count(*), count(store_id) into n, m from public.ft_open_requests;
  select coalesce(jsonb_agg(distinct store_name), '[]') into miss from public.ft_open_requests where store_id is null;
  return jsonb_build_object('ok', true, 'rows', n, 'matched', m, 'unmatched', miss);
end $$;

create or replace function public.pt_ft_status_replace(rows jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare first boolean := not exists (select 1 from public.ft_status); today date := private.today(); n int;
begin
  if current_user not in ('service_role', 'postgres', 'supabase_admin') then raise exception 'not allowed'; end if;
  if jsonb_typeof(rows) <> 'array' then raise exception 'rows must be an array'; end if;
  if jsonb_array_length(rows) = 0 then return jsonb_build_object('ok', true, 'rows', 0); end if;      -- a failed read must not look like 680 changes
  create temp table if not exists _fs (req_id text, kind text, rn int, skey text, store_name text, position text, req_date date, on_date date) on commit drop;
  delete from _fs where true;
  insert into _fs select r->>'req_id', r->>'kind', row_number() over (partition by r->>'req_id', r->>'kind' order by o), private.hc_key(r->>'store'), btrim(r->>'store'),
      private.hc_pos(r->>'position'), nullif(r->>'req_date', '')::date, nullif(r->>'on_date', '')::date
    from jsonb_array_elements(rows) with ordinality x(r, o) where coalesce(r->>'req_id', '') <> '' and private.hc_key(r->>'store') <> '';
  update public.ft_status s set gone_on = today where s.gone_on is null and not exists (select 1 from _fs f where f.req_id = s.req_id and f.kind = s.kind and f.rn = s.rn);
  insert into public.ft_status as s (req_id, kind, rn, skey, store_name, position, req_date, since)
  select f.req_id, f.kind, f.rn, f.skey, f.store_name, f.position, f.req_date,
      coalesce(case when f.on_date <= today then f.on_date end, (select l.left_on from public.ft_left l where l.req_id = f.req_id and l.req_date is not distinct from f.req_date), case when not first then today end)
    from _fs f
  on conflict (req_id, kind, rn) do update set skey = excluded.skey, store_name = excluded.store_name, position = excluded.position, req_date = excluded.req_date, gone_on = null,
    -- back within 3 days = a short disturbance in the sheet: the first day (or "unknown") stays
    since = case when s.gone_on is null or s.gone_on >= today - 3 then s.since else excluded.since end
    where s.gone_on is not null or (s.skey, s.store_name, s.position, s.req_date) is distinct from (excluded.skey, excluded.store_name, excluded.position, excluded.req_date);
  select count(*) into n from _fs;
  return jsonb_build_object('ok', true, 'rows', n);
end $$;
revoke all on function public.pt_ft_status_replace(jsonb) from public, anon, authenticated;
grant execute on function public.pt_ft_status_replace(jsonb) to service_role;

create or replace function private.hc_store_json(sid bigint, y int) returns jsonb
language sql stable security definer set search_path = '' as $$
  with k as (select private.hc_keys(sid) ks), a as (select id, as_of from public.hc_uploads where id = private.hc_actual_id())
  select jsonb_build_object('year', y, 'asOf', (select to_char(as_of, 'DD/MM/YYYY') from a),
    'plan', (select sum(r.n) from public.hc_rows r, k where r.upload_id = private.hc_plan_id(y) and r.skey = any(k.ks)),
    'actual', (select sum(r.n) from public.hc_rows r, k where r.upload_id = (select id from a) and r.skey = any(k.ks)),
    'done', (select count(*) from public.hc_hired h, k where h.kind = 'done' and h.skey = any(k.ks) and h.on_date > (select as_of from a) and h.on_date <= private.today()),
    'accept', (select count(*) from public.hc_hired h, k where h.skey = any(k.ks) and (h.kind = 'accept' or h.on_date > private.today())),
    'opened', (select count(*) from public.ft_open_requests f where f.store_id = sid and f.req_date > (select as_of from a)),
    'cancel', (select count(*) from public.ft_status t, k where t.kind = 'cancel' and t.gone_on is null and t.skey = any(k.ks) and coalesce(t.since, t.req_date) > (select as_of from a)),
    'hold', (select count(*) from public.ft_status t, k where t.kind = 'hold' and t.gone_on is null and t.skey = any(k.ks) and coalesce(t.since, t.req_date) > (select as_of from a)),
    'open', (select count(*) from public.ft_open_requests f where f.store_id = sid)) $$;

create or replace function public.pt_hc_store(store bigint, y int default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare me public.profiles := private.me(); yy int := coalesce(y, extract(year from private.today())::int); ks text[] := private.hc_keys(store); aid bigint := private.hc_actual_id(); d date;
begin
  if not private.hc_viewer() then perform private.fail('Không có quyền xem headcount.'); end if;
  select as_of into d from public.hc_uploads where id = aid;
  return jsonb_build_object('ok', true, 'store', (select name from public.stores where id = pt_hc_store.store), 'sum', private.hc_store_json(store, yy),
    'changes', coalesce((select jsonb_agg(jsonb_build_object('k', k, 'pos', pos, 'd', dd) order by dd desc nulls first, pos) from (
      select case when h.on_date > private.today() then 'accept' else h.kind end k, h.position pos, h.on_date dd from public.hc_hired h where h.skey = any(ks) and (h.kind = 'accept' or h.on_date > d)
      union all select 'open', private.hc_pos(f.position), f.req_date from public.ft_open_requests f where f.store_id = pt_hc_store.store and f.req_date > d
      union all select t.kind, t.position, t.since from public.ft_status t where t.gone_on is null and t.skey = any(ks) and coalesce(t.since, t.req_date) > d) c), '[]'),
    'positions', coalesce((select jsonb_agg(jsonb_build_object('pos', pos, 'plan', pl, 'actual', ac, 'done', dn, 'accept', ap, 'open', op) order by pl desc nulls last, ac desc nulls last, pos) from (
      select pos, sum(pl) pl, sum(ac) ac, coalesce(sum(dn), 0) dn, coalesce(sum(ap), 0) ap, coalesce(sum(op), 0) op from (
        select position pos, n pl, null::int ac, null::int dn, null::int ap, null::int op from public.hc_rows where upload_id = private.hc_plan_id(yy) and skey = any(ks)
        union all select position, null, n, null, null, null from public.hc_rows where upload_id = aid and skey = any(ks)
        union all select position, null, null, 1, null, null from public.hc_hired where kind = 'done' and skey = any(ks) and on_date > d and on_date <= private.today()
        union all select position, null, null, null, 1, null from public.hc_hired where skey = any(ks) and (kind = 'accept' or on_date > private.today())
        union all select private.hc_pos(position), null, null, null, null, 1 from public.ft_open_requests f where f.store_id = pt_hc_store.store) u group by pos) t), '[]'));
end $$;
