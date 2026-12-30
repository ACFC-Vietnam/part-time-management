-- 0035: what changed in full-time recruitment since the last actual headcount file (Luan, 30/12/2026). Needs 0031; run again after any re-run of 0031.
--   opened = requests still being recruited (NEW MASTER, Processing) with a request date after the cut-off date
--   done   = Onboarded / Transfer after the cut-off · accept = Accept Offer now. Cancel and On hold have no usable date in NEW MASTER, so they are not listed.

create or replace function private.hc_store_json(sid bigint, y int) returns jsonb
language sql stable security definer set search_path = '' as $$
  with k as (select private.hc_keys(sid) ks), a as (select id, as_of from public.hc_uploads where id = private.hc_actual_id())
  select jsonb_build_object('year', y, 'asOf', (select to_char(as_of, 'DD/MM/YYYY') from a),
    'plan', (select sum(r.n) from public.hc_rows r, k where r.upload_id = private.hc_plan_id(y) and r.skey = any(k.ks)),
    'actual', (select sum(r.n) from public.hc_rows r, k where r.upload_id = (select id from a) and r.skey = any(k.ks)),
    'done', (select count(*) from public.hc_hired h, k where h.kind = 'done' and h.skey = any(k.ks) and h.on_date > (select as_of from a) and h.on_date <= private.today()),
    'accept', (select count(*) from public.hc_hired h, k where h.skey = any(k.ks) and (h.kind = 'accept' or h.on_date > private.today())),
    'opened', (select count(*) from public.ft_open_requests f where f.store_id = sid and f.req_date > (select as_of from a)),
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
      union all select 'open', private.hc_pos(f.position), f.req_date from public.ft_open_requests f where f.store_id = pt_hc_store.store and f.req_date > d) c), '[]'),
    'positions', coalesce((select jsonb_agg(jsonb_build_object('pos', pos, 'plan', pl, 'actual', ac, 'done', dn, 'accept', ap, 'open', op) order by pl desc nulls last, ac desc nulls last, pos) from (
      select pos, sum(pl) pl, sum(ac) ac, coalesce(sum(dn), 0) dn, coalesce(sum(ap), 0) ap, coalesce(sum(op), 0) op from (
        select position pos, n pl, null::int ac, null::int dn, null::int ap, null::int op from public.hc_rows where upload_id = private.hc_plan_id(yy) and skey = any(ks)
        union all select position, null, n, null, null, null from public.hc_rows where upload_id = aid and skey = any(ks)
        union all select position, null, null, 1, null, null from public.hc_hired where kind = 'done' and skey = any(ks) and on_date > d and on_date <= private.today()
        union all select position, null, null, null, 1, null from public.hc_hired where skey = any(ks) and (kind = 'accept' or on_date > private.today())
        union all select private.hc_pos(position), null, null, null, null, 1 from public.ft_open_requests f where f.store_id = pt_hc_store.store) u group by pos) t), '[]'));
end $$;
